"""One persistent WebSocket connection, and the JSON-RPC calls over it."""

from __future__ import annotations

import asyncio
import inspect
import itertools
import json
from collections.abc import Awaitable, Callable, Iterable
from contextlib import suppress
from functools import partial
from typing import TYPE_CHECKING, TypeVar, cast
from weakref import ReferenceType

from ._failure import connection_closed
from ._http_request import _run_with_deadline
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
from .transport import _valid_id, strip_url_query
from .types import DEFAULT_REQUEST_OPTIONS, JsonRpcId, JsonRpcParams, JsonValue, RequestOptions

if TYPE_CHECKING:
    from websockets.asyncio.client import ClientConnection

T = TypeVar("T")
Notification = dict[str, JsonValue]
NotificationListener = Callable[[Notification], object]
# Called with whether the connection was lost, and not closed by the caller.
EndListener = Callable[[bool], object]


class _SubscriptionCall(list[JsonValue]):
    """The parameters of a call that starts or ends a subscription, and what its result does.

    The transport finishes the call before it reads the next message, which may be about the
    same subscription. It does so also when nobody waits for the call any more.
    """

    def __init__(self, params: Iterable[JsonValue], use: Callable[[JsonValue], None]) -> None:
        super().__init__(params)
        self._use: Callable[[JsonValue], None] | None = use
        self.result: JsonValue = None

    def finish(self, result: JsonValue) -> None:
        """Use the result, if this has not been done."""
        use, self._use = self._use, None
        if use is not None:
            self.result = result
            use(result)


def _notification_params(notification: Notification) -> tuple[JsonRpcId, JsonValue] | None:
    params = notification.get("params")
    if not isinstance(params, dict):
        return None
    subscription_id = params.get("subscription")
    if not _valid_id(subscription_id) or "result" not in params:
        return None
    return subscription_id, params["result"]


def _notify(listener: Callable[[T], object], value: T) -> None:
    # A listener cannot interrupt notification routing.
    with suppress(Exception):
        result = listener(value)
        if inspect.isawaitable(result):
            asyncio.ensure_future(cast(Awaitable[object], result))


class WebSocketJsonRpcTransport:
    """Lazy persistent WebSocket transport; the credential URL is never exposed."""

    # On the class, because a subclass of yours may not call ``super().__init__``.
    _end_listeners: set[EndListener] | None = None
    # The routes of all its subscriptions. They have the transport, so this must not keep them.
    _subscription_routes: ReferenceType[object] | None = None
    # Whether the program has sent a request to subscribe on this connection itself.
    _has_others = False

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
        # The time limit of the call that holds the lock and connects.
        self._connecting: asyncio.Timeout | None = None
        self._reader_task: asyncio.Task[None] | None = None
        self._pending: dict[JsonRpcId, asyncio.Future[object]] = {}
        self._subscription_calls: dict[JsonRpcId, _SubscriptionCall] = {}
        self._listeners: set[NotificationListener] = set()
        # Makes the error of what ends with the last connection. It says why that was lost.
        self._loss: Callable[[], ErpcTransportError] = connection_closed
        self._closed = False

    @property
    def endpoint(self) -> str:
        """Return a diagnostic-safe endpoint without direct query values."""
        return strip_url_query(self._connection_url)

    def _ensure_open(self) -> None:
        if self._closed:
            raise ErpcTransportError("WebSocket transport is closed")

    async def _ensure_connection(self) -> ClientConnection:
        self._ensure_open()
        if self._connection is not None:
            return self._connection
        # Loaded here, because a program that opens no subscription never needs it.
        from ._websocket_connection import CONNECT_ERRORS, _connect_error, _DirectConnect

        connection_error: ErpcTransportError | ErpcTimeoutError
        try:
            # The limit includes the wait for another call that connects.
            async with asyncio.timeout(self._timeout) as limit, self._connect_lock:
                self._ensure_open()
                if self._connection is None:
                    self._connecting = limit
                    try:
                        connection = await _DirectConnect(
                            self._connection_url, open_timeout=self._timeout
                        )
                    finally:
                        self._connecting = None
                    self._connection, self._has_others = connection, False
                    self._reader_task = asyncio.create_task(self._read(connection))
                    # `close` may have come just now. It waits for the lock, and closes this.
                    self._ensure_open()
                    return connection  # It may have ended by now, and `_connection` is `None`.
                return self._connection
        except TimeoutError:
            connection_error = ErpcTimeoutError(self._timeout)
        except CONNECT_ERRORS as error:
            has_key = bool(self._credential) and not self._direct
            connection_error = _connect_error(error, rpc_key=has_key)
        self._ensure_open()
        raise connection_error

    async def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        connection = await self._ensure_connection()
        from ._websocket_connection import CONNECTION_ERRORS

        request_id = next(self._ids)
        body: dict[str, object] = {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": method,
        }
        if params is not None:
            body["params"] = params
        text = json.dumps(body)
        sending = False

        async def send() -> None:
            nonlocal sending
            sending = True
            await connection.send(text)

        future: asyncio.Future[object] = asyncio.get_running_loop().create_future()
        # The connection may end while the request is still being sent. Then nobody waits for the
        # error of this, and asyncio would log it.
        future.add_done_callback(lambda done: done.cancelled() or done.exception())
        self._pending[request_id] = future
        if isinstance(params, _SubscriptionCall):
            self._subscription_calls[request_id] = params
        elif method.endswith(("Subscribe", "_subscribe")):
            self._has_others = True
        request_error: ErpcTransportError | None = None
        try:
            try:
                await _run_with_deadline(send(), self._timeout, options)
                response = await _run_with_deadline(future, self._timeout, options)
            except (ErpcAbortedError, ErpcTimeoutError):
                raise
            except CONNECTION_ERRORS:
                request_error = ErpcTransportError("Unable to reach ERPC WebSocket")
        finally:
            self._pending.pop(request_id, None)
            if not sending:
                # Cancelled before it was sent, so no answer comes. One that is cancelled later
                # is in the buffer of the connection, and arrives.
                self._subscription_calls.pop(request_id, None)
        if request_error is not None:
            raise request_error
        if not isinstance(response, dict) or response.get("id") != request_id:
            raise ErpcInvalidResponseError("ERPC returned an invalid WebSocket response")
        rpc_error = response.get("error")
        if rpc_error is not None:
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

    def _send_only(self, method: str, params: list[JsonValue]) -> None:
        """Send this if there is a connection. Nobody waits for it, or gets its answer.

        It is written now, and so before each later request. This needs no task, which could wait
        for room to write, and would still do so when the program ends.
        """
        if self._connection is None:
            return
        body = {"jsonrpc": "2.0", "id": next(self._ids), "method": method, "params": params}
        with suppress(Exception):  # The connection may be about to end.
            self._connection.protocol.send_text(json.dumps(body).encode())
            self._connection.send_data()

    async def _read(self, connection: ClientConnection) -> None:
        from ._websocket_connection import CONNECTION_ERRORS

        ended = True
        try:
            async for raw in connection:
                try:
                    value = json.loads(raw)
                except (RecursionError, TypeError, ValueError):
                    continue
                if not isinstance(value, dict):
                    continue
                request_id = value.get("id")
                if _valid_id(request_id):
                    pending = self._pending.get(request_id)
                    if pending is not None and not pending.done():
                        pending.set_result(value)
                    call = self._subscription_calls.pop(request_id, None)
                    if call is not None and value.get("error") is None:
                        call.finish(value.get("result"))
                elif isinstance(value.get("method"), str) and "params" in value:
                    notification = cast(Notification, value)
                    for listener in tuple(self._listeners):
                        _notify(listener, notification)
        except asyncio.CancelledError:
            ended = False
            raise
        except CONNECTION_ERRORS:
            pass
        finally:
            self._subscription_calls.clear()
            if self._connection is connection:
                self._connection = None
            if ended:
                # After `close`, the last frame of the server only answers that of the client.
                frame = None if self._closed else connection.protocol.close_rcvd
                self._loss = partial(connection_closed, frame, self._redactions)
                error = self._loss()
                for pending in tuple(self._pending.values()):
                    if not pending.done():
                        pending.set_exception(error)
                self._end_subscriptions(lost=not self._closed)

    def _end_subscriptions(self, *, lost: bool) -> None:
        ended, self._end_listeners = self._end_listeners, None
        for listener in tuple(ended or ()):
            # A listener of the program that fails must not keep a subscription open.
            with suppress(Exception):
                listener(lost)

    def on_notification(self, listener: NotificationListener) -> Callable[[], None]:
        self._listeners.add(listener)

        def remove() -> None:
            self._listeners.discard(listener)

        return remove

    def on_end(self, listener: EndListener) -> Callable[[], None]:
        """Call the listener once when the connection ends."""
        listeners = self._end_listeners = self._end_listeners or set()
        listeners.add(listener)

        def remove() -> None:
            listeners.discard(listener)

        return remove

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        if self._connecting is not None and not self._connecting.expired():
            # The call that connects ends now, and then each one that waits for it.
            self._connecting.reschedule(asyncio.get_running_loop().time())
        # Nothing stays open when the program stops waiting for this.
        self._closing = asyncio.create_task(self._end())
        await asyncio.shield(self._closing)

    async def _end(self) -> None:
        async with self._connect_lock:  # After the last call that connects, or waits for that.
            connection, self._connection = self._connection, None
            reader, self._reader_task = self._reader_task, None
        if connection is not None:
            # The server may have stopped reading, and nobody waits longer than a second for that.
            with suppress(Exception):
                try:
                    async with asyncio.timeout(1):
                        await connection.close()
                except TimeoutError:
                    connection.transport.abort()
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
