"""Persistent WebSocket JSON-RPC transport and subscription helpers."""

from __future__ import annotations

import asyncio
import inspect
import itertools
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable
from contextlib import suppress
from typing import Any, Generic, TypeVar, cast

from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import WebSocketException

from ._log_privacy import WEBSOCKET_LOGGER
from .config import hosted_redactions
from .errors import (
    ErpcAbortedError,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    ErpcNotConfiguredError,
    ErpcTimeoutError,
    ErpcTransportError,
    redact_text,
    redact_value,
)
from .transport import _wait, strip_url_query
from .types import (
    DEFAULT_REQUEST_OPTIONS,
    JsonRpcId,
    JsonRpcParams,
    JsonValue,
    RequestOptions,
)

SubscriptionId = int | str
Notification = dict[str, JsonValue]
NotificationListener = Callable[[Notification], object]
SubscriptionListener = Callable[[JsonValue], object]
# Called with whether the connection was lost, and not closed by the caller.
EndListener = Callable[[bool], object]
TId = TypeVar("TId", int, str)


class _DirectConnect(connect):
    """Connects to the given host only.

    The base class follows a handshake redirect, which would hand the caller's
    subscriptions and transactions to a host they never configured.
    """

    def __init__(self, uri: str, **options: Any) -> None:
        super().__init__(uri, logger=WEBSOCKET_LOGGER, **options)

    def process_redirect(self, exc: Exception) -> Exception | str:
        return exc


def _notify(listener: NotificationListener, notification: Notification) -> None:
    # A listener cannot interrupt notification routing.
    with suppress(Exception):
        result = listener(notification)
        if inspect.isawaitable(result):
            asyncio.ensure_future(cast(Awaitable[object], result))


class WebSocketJsonRpcTransport:
    """Lazy persistent WebSocket transport; the credential URL is never exposed."""

    # On the class, because a subclass of yours may not call ``super().__init__``.
    _end_listeners: frozenset[EndListener] = frozenset()

    def __init__(
        self,
        connection_url: str,
        credential: str,
        timeout: float,
        *,
        direct: bool = False,
        redactions: Iterable[str] = (),
    ) -> None:
        self._connection_url = connection_url
        self._credential = credential
        self._timeout = timeout
        self._direct = direct
        self._redactions = tuple(redactions) or hosted_redactions(credential, {}, connection_url)
        self._ids = itertools.count(1)
        self._connection: ClientConnection | None = None
        self._connect_lock = asyncio.Lock()
        self._reader_task: asyncio.Task[None] | None = None
        self._pending: dict[JsonRpcId, asyncio.Future[object]] = {}
        self._listeners: set[NotificationListener] = set()
        self._closed = False

    @property
    def endpoint(self) -> str:
        """Return a diagnostic-safe endpoint without direct query values."""
        return strip_url_query(self._connection_url)

    async def _ensure_connection(self) -> ClientConnection:
        if self._closed:
            raise ErpcTransportError("WebSocket transport is closed")
        if self._connection is not None:
            return self._connection
        async with self._connect_lock:
            if self._connection is not None:
                return self._connection
            connection_error: ErpcTransportError | ErpcTimeoutError | None = None
            try:
                async with asyncio.timeout(self._timeout):
                    connection = await _DirectConnect(
                        self._connection_url, open_timeout=self._timeout
                    )
            except TimeoutError:
                connection_error = ErpcTimeoutError(self._timeout)
            except (OSError, WebSocketException):
                connection_error = ErpcTransportError("Unable to reach ERPC WebSocket")
            if connection_error is not None:
                raise connection_error
            self._connection = connection
            self._reader_task = asyncio.create_task(self._read(connection))
            return connection

    async def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        connection = await self._ensure_connection()
        request_id = next(self._ids)
        body: dict[str, object] = {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": method,
        }
        if params is not None:
            body["params"] = params
        future: asyncio.Future[object] = asyncio.get_running_loop().create_future()
        self._pending[request_id] = future
        request_error: ErpcTransportError | None = None
        try:
            try:
                await _wait(connection.send(json.dumps(body)), self._timeout, options)
                response = await _wait(future, self._timeout, options)
            except (ErpcAbortedError, ErpcTimeoutError):
                raise
            except (OSError, WebSocketException):
                request_error = ErpcTransportError("Unable to reach ERPC WebSocket")
        finally:
            self._pending.pop(request_id, None)
        if request_error is not None:
            raise request_error
        if not isinstance(response, dict) or response.get("id") != request_id:
            raise ErpcInvalidResponseError("ERPC returned an invalid WebSocket response")
        if "error" in response:
            rpc_error = response["error"]
            if not isinstance(rpc_error, dict):
                raise ErpcInvalidResponseError("ERPC returned an invalid RPC error")
            code = rpc_error.get("code")
            message = rpc_error.get("message")
            if not isinstance(code, int) or isinstance(code, bool) or not isinstance(message, str):
                raise ErpcInvalidResponseError("ERPC returned an invalid RPC error")
            data = rpc_error.get("data")
            raise ErpcJsonRpcError(
                code,
                redact_text(message, self._redactions),
                redact_value(data, self._redactions) if data is not None else None,
            )
        if "result" not in response:
            raise ErpcInvalidResponseError("ERPC returned an invalid WebSocket response")
        return cast(JsonValue, response["result"])

    async def _read(self, connection: ClientConnection) -> None:
        error: ErpcTransportError | None = ErpcTransportError("ERPC WebSocket connection closed")
        try:
            async for raw in connection:
                try:
                    value = json.loads(raw)
                except (TypeError, ValueError):
                    continue
                if not isinstance(value, dict):
                    continue
                request_id = value.get("id")
                if isinstance(request_id, (int, str)) and not isinstance(request_id, bool):
                    pending = self._pending.get(request_id)
                    if pending is not None and not pending.done():
                        pending.set_result(value)
                elif isinstance(value.get("method"), str) and "params" in value:
                    notification = cast(Notification, value)
                    for listener in tuple(self._listeners):
                        _notify(listener, notification)
        except asyncio.CancelledError:
            error = None
            raise
        except (OSError, WebSocketException):
            pass
        finally:
            if self._connection is connection:
                self._connection = None
            if error is not None:
                for pending in tuple(self._pending.values()):
                    if not pending.done():
                        pending.set_exception(error)
                self._end_subscriptions(lost=not self._closed)

    def _end_subscriptions(self, *, lost: bool) -> None:
        ended, self._end_listeners = self._end_listeners, frozenset()
        for listener in ended:
            listener(lost)

    def on_notification(self, listener: NotificationListener) -> Callable[[], None]:
        self._listeners.add(listener)

        def remove() -> None:
            self._listeners.discard(listener)

        return remove

    def on_end(self, listener: EndListener) -> Callable[[], None]:
        """Call the listener once when the connection ends."""
        self._end_listeners |= {listener}

        def remove() -> None:
            self._end_listeners -= {listener}

        return remove

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        connection, self._connection = self._connection, None
        reader, self._reader_task = self._reader_task, None
        if connection is not None:
            with suppress(Exception):
                await connection.close()
        if reader is not None:
            reader.cancel()
            await asyncio.gather(reader, return_exceptions=True)
        error = ErpcTransportError("WebSocket transport is closed")
        for pending in tuple(self._pending.values()):
            if not pending.done():
                pending.set_exception(error)
        self._pending.clear()
        self._end_subscriptions(lost=False)
        self._listeners.clear()


class UnavailableWebSocketJsonRpcTransport(WebSocketJsonRpcTransport):
    """A local transport target for an unconfigured subscription namespace."""

    def __init__(self, namespace: str) -> None:
        self._namespace = namespace
        self._listeners: set[NotificationListener] = set()

    @property
    def endpoint(self) -> str:
        return ""

    async def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        del method, params, options
        raise ErpcNotConfiguredError(self._namespace)

    async def close(self) -> None:
        self._listeners.clear()


class _End:
    """The last item of a subscription."""

    def __init__(self, lost: bool) -> None:
        self.lost = lost


class RpcSubscription(Generic[TId], AsyncIterator[JsonValue]):
    """An async iterator over one subscription with idempotent unsubscribe.

    The iteration ends after ``unsubscribe`` or ``close``. It raises
    ``ErpcTransportError`` when the connection is lost.
    """

    def __init__(
        self,
        subscription_id: TId,
        queue: asyncio.Queue[JsonValue | _End],
        unsubscribe: Callable[[], Awaitable[bool]],
    ) -> None:
        self.id: TId = subscription_id
        self._queue = queue
        self._unsubscribe = unsubscribe
        self._closed = False

    def __aiter__(self) -> RpcSubscription[TId]:
        return self

    async def __anext__(self) -> JsonValue:
        if self._closed and self._queue.empty():
            raise StopAsyncIteration
        item = await self._queue.get()
        if not isinstance(item, _End):
            return item
        self._queue.put_nowait(item)
        if item.lost:
            raise ErpcTransportError("ERPC WebSocket connection closed")
        raise StopAsyncIteration

    async def unsubscribe(self) -> bool:
        if self._closed:
            return True
        result = await self._unsubscribe()
        if result:
            self._closed = True
        return result


def _notification_params(notification: Notification) -> tuple[SubscriptionId, JsonValue] | None:
    params = notification.get("params")
    if not isinstance(params, dict):
        return None
    subscription_id = params.get("subscription")
    if (
        not isinstance(subscription_id, (int, str))
        or isinstance(subscription_id, bool)
        or "result" not in params
    ):
        return None
    return subscription_id, params["result"]


class _SubscriptionsBase:
    def __init__(self, transport: WebSocketJsonRpcTransport) -> None:
        self._transport = transport

    def on_notification(self, listener: NotificationListener) -> Callable[[], None]:
        return self._transport.on_notification(listener)

    async def raw(self, method: str, params: JsonRpcParams | None = None) -> JsonValue:
        return await self._transport.request(method, params)

    async def close(self) -> None:
        await self._transport.close()

    async def _subscribe(
        self,
        subscribe_method: str,
        params: list[JsonValue],
        unsubscribe_method: str,
        listener: SubscriptionListener | None,
    ) -> RpcSubscription[int] | RpcSubscription[str]:
        queue: asyncio.Queue[JsonValue | _End] = asyncio.Queue()
        ended: _End | None = None
        subscription_id: SubscriptionId | None = None
        # The server may send the first notifications together with its answer.
        early: list[Notification] | None = []

        def notification(received: Notification) -> object:
            if early is not None:
                early.append(received)
                return None
            value = _notification_params(received)
            if value is None or value[0] != subscription_id:
                return None
            queue.put_nowait(value[1])
            return listener(value[1]) if listener is not None else None

        def deliver_early() -> None:
            nonlocal early
            held, early = early or [], None
            for received in held:
                _notify(notification, received)
            if ended is not None:
                queue.put_nowait(ended)

        def end(lost: bool) -> None:
            nonlocal ended
            remove()
            if ended is not None:
                # The connection was lost right after the answer to unsubscribe.
                ended.lost = ended.lost and lost
                return
            ended = _End(lost)
            if early is None:
                queue.put_nowait(ended)

        removers = [self._transport.on_notification(notification)]
        # A transport of your own may not have this method.
        on_end = getattr(self._transport, "on_end", None)
        if on_end is not None:
            removers.append(on_end(end))

        def remove() -> None:
            for remover in removers:
                remover()

        try:
            raw_id = await self._transport.request(subscribe_method, params)
            if not isinstance(raw_id, (int, str)) or isinstance(raw_id, bool):
                raise ErpcInvalidResponseError("ERPC returned an invalid subscription id")
            subscription_id = raw_id
            # The caller has its subscription before the listener runs.
            asyncio.get_running_loop().call_soon(deliver_early)
        except BaseException:
            # Also when the caller cancels the wait.
            remove()
            raise

        async def unsubscribe() -> bool:
            # The next connection may use this id for another subscription.
            if ended is not None:
                return True
            result = await self._transport.request(unsubscribe_method, [subscription_id])
            if not isinstance(result, bool):
                raise ErpcInvalidResponseError("ERPC returned an invalid unsubscribe result")
            if result:
                end(False)
            return result

        if isinstance(subscription_id, int):
            return RpcSubscription(subscription_id, queue, unsubscribe)
        return RpcSubscription(subscription_id, queue, unsubscribe)


class EthereumSubscriptions(_SubscriptionsBase):
    async def subscribe(
        self,
        subscription: str,
        *options: JsonValue,
        listener: SubscriptionListener | None = None,
    ) -> RpcSubscription[str]:
        result = await self._subscribe(
            "eth_subscribe", [subscription, *options], "eth_unsubscribe", listener
        )
        if not isinstance(result.id, str):
            await result.unsubscribe()
            raise ErpcInvalidResponseError("ERPC returned an invalid subscription id")
        return result


class SolanaSubscriptions(_SubscriptionsBase):
    async def account_subscribe(
        self,
        address: str,
        options: dict[str, JsonValue] | None = None,
        *,
        listener: SubscriptionListener | None = None,
    ) -> RpcSubscription[int]:
        params: list[JsonValue] = [address]
        if options is not None:
            params.append(options)
        return await self._numeric_subscribe(
            "accountSubscribe", params, "accountUnsubscribe", listener
        )

    async def transaction_subscribe(
        self,
        filter: dict[str, JsonValue],
        options: dict[str, JsonValue] | None = None,
        *,
        listener: SubscriptionListener | None = None,
    ) -> RpcSubscription[int]:
        params: list[JsonValue] = [filter]
        if options is not None:
            params.append(options)
        return await self._numeric_subscribe(
            "transactionSubscribe", params, "transactionUnsubscribe", listener
        )

    async def raw_subscribe(
        self,
        subscribe_method: str,
        params: list[JsonValue],
        unsubscribe_method: str,
        *,
        listener: SubscriptionListener | None = None,
    ) -> RpcSubscription[int] | RpcSubscription[str]:
        return await self._subscribe(subscribe_method, params, unsubscribe_method, listener)

    async def _numeric_subscribe(
        self,
        subscribe_method: str,
        params: list[JsonValue],
        unsubscribe_method: str,
        listener: SubscriptionListener | None,
    ) -> RpcSubscription[int]:
        result = await self._subscribe(subscribe_method, params, unsubscribe_method, listener)
        if not isinstance(result.id, int) or isinstance(result.id, bool):
            await result.unsubscribe()
            raise ErpcInvalidResponseError("ERPC returned an invalid subscription id")
        return result
