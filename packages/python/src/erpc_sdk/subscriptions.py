"""Persistent WebSocket JSON-RPC transport and subscription helpers."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Generic, TypeVar

from ._websocket_transport import (
    EndListener,
    Notification,
    NotificationListener,
    UnavailableWebSocketJsonRpcTransport,
    WebSocketJsonRpcTransport,
    _notify,
)
from .config import hosted_redactions as hosted_redactions
from .errors import ErpcAbortedError as ErpcAbortedError
from .errors import ErpcInvalidResponseError, ErpcTransportError
from .errors import ErpcJsonRpcError as ErpcJsonRpcError
from .errors import ErpcNotConfiguredError as ErpcNotConfiguredError
from .errors import ErpcTimeoutError as ErpcTimeoutError
from .errors import redact_text as redact_text
from .errors import redact_value as redact_value
from .transport import strip_url_query as strip_url_query
from .types import DEFAULT_REQUEST_OPTIONS as DEFAULT_REQUEST_OPTIONS
from .types import JsonRpcId as JsonRpcId
from .types import JsonRpcParams, JsonValue
from .types import RequestOptions as RequestOptions

SubscriptionId = int | str
SubscriptionListener = Callable[[JsonValue], object]
TId = TypeVar("TId", int, str)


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


__all__ = [
    "EndListener",
    "EthereumSubscriptions",
    "Notification",
    "NotificationListener",
    "RpcSubscription",
    "SolanaSubscriptions",
    "SubscriptionId",
    "SubscriptionListener",
    "TId",
    "UnavailableWebSocketJsonRpcTransport",
    "WebSocketJsonRpcTransport",
]
