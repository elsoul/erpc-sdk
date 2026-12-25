"""Persistent WebSocket JSON-RPC transport and subscription helpers."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Generic, Literal, TypeVar

from ._failure import connection_closed
from ._subscription_routes import _ById, _End, _Routes, _shared_routes
from ._websocket_transport import (
    EndListener,
    Notification,
    NotificationListener,
    UnavailableWebSocketJsonRpcTransport,
    WebSocketJsonRpcTransport,
    _notify,
    _SubscriptionCall,
)
from .config import hosted_redactions as hosted_redactions
from .errors import ErpcAbortedError as ErpcAbortedError
from .errors import ErpcError, ErpcInvalidResponseError, ErpcTransportError
from .errors import ErpcJsonRpcError as ErpcJsonRpcError
from .errors import ErpcNotConfiguredError as ErpcNotConfiguredError
from .errors import ErpcTimeoutError as ErpcTimeoutError
from .errors import redact_text as redact_text
from .errors import redact_value as redact_value
from .transport import _valid_id
from .transport import strip_url_query as strip_url_query
from .types import DEFAULT_REQUEST_OPTIONS as DEFAULT_REQUEST_OPTIONS
from .types import JsonRpcId as JsonRpcId
from .types import JsonRpcParams, JsonValue
from .types import RequestOptions as RequestOptions

SubscriptionId = int | str
SubscriptionListener = Callable[[JsonValue], object]
TId = TypeVar("TId", int, str)


class RpcSubscription(Generic[TId], AsyncIterator[JsonValue]):
    """An async iterator over one subscription with idempotent unsubscribe.

    The iteration ends after ``unsubscribe`` or ``close``, and after the last
    notification of ``signature_subscribe``. It raises ``ErpcTransportError`` when the
    connection is lost.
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
            raise item.error()
        raise StopAsyncIteration

    async def unsubscribe(self) -> bool:
        """End this subscription, and no other one that has the same id.

        When you stop waiting for it, the answer of the server still ends the subscription.
        """
        if self._closed:
            return True
        result = await self._unsubscribe()
        if result:
            # An async listener that has been called starts in the next turn of the event loop.
            await asyncio.sleep(0)
            self._closed = True
        return result


def _is_signature_result(result: JsonValue) -> bool:
    """Whether the transaction was processed. The node ends the subscription after this."""
    value = result.get("value") if isinstance(result, dict) else None
    return isinstance(value, dict) and "err" in value


def _with_options(target: JsonValue, options: dict[str, JsonValue] | None) -> list[JsonValue]:
    return [target] if options is None else [target, options]


class _SubscriptionsBase:
    def __init__(self, transport: WebSocketJsonRpcTransport) -> None:
        self._transport = transport
        self._closings = 0
        self._routes = _shared_routes(transport)
        self._open = self._routes.ends if self._routes else _ById[Callable[[], None]]()

    def on_notification(self, listener: NotificationListener) -> Callable[[], None]:
        return self._transport.on_notification(listener)

    async def raw(self, method: str, params: JsonRpcParams | None = None) -> JsonValue:
        return await self._transport.request(method, params)

    async def close(self) -> None:
        self._closings += 1  # From here on, no listener of a subscription so far is called.
        await self._transport.close()
        await asyncio.sleep(0)  # An async listener that was called before starts in the next turn.

    async def _subscribe(
        self,
        subscribe_method: str,
        params: list[JsonValue],
        unsubscribe_method: str,
        listener: SubscriptionListener | None,
        is_last: Callable[[JsonValue], bool] | None = None,
    ) -> RpcSubscription[int] | RpcSubscription[str]:
        """Subscribe. After a notification that ``is_last``, the server has ended it."""
        queue: asyncio.Queue[JsonValue | _End] = asyncio.Queue()
        ended: _End | None = None
        finished, delivered, wanted, closings = False, False, True, self._closings
        # What comes before the caller has its subscription.
        held: list[JsonValue] | None = []

        def receive(value: JsonValue) -> None:
            nonlocal finished
            if held is not None:
                held.append(value)
            elif not finished:
                queue.put_nowait(value)
                if is_last is not None and is_last(value):
                    finished = True
                    end(False)
                if listener is not None and closings == self._closings:
                    _notify(listener, value)

        def deliver_held() -> None:
            nonlocal held, delivered
            # An end that came while they were held is not in the queue yet.
            values, held_end, held = held or [], ended, None
            for value in values:
                receive(value)
            if held_end is not None:
                queue.put_nowait(held_end)
            delivered = True

        def end(lost: bool, error: Callable[[], ErpcTransportError] = connection_closed) -> None:
            nonlocal ended
            remove()
            if ended is not None:
                # It counts as lost only if nothing else has ended it.
                ended.lost = ended.lost and lost
                return
            ended = _End(lost, error)
            if held is None:
                queue.put_nowait(ended)

        def connection_ended(lost: bool) -> None:
            end(lost, getattr(self._transport, "_loss", connection_closed))

        routes = self._routes or _Routes(self._transport)
        call = routes.add_call()
        removers: list[Callable[[], None]] = []
        # A transport of your own may not have this method.
        if on_end := getattr(self._transport, "on_end", None):
            removers.append(on_end(connection_ended))

        def remove() -> None:
            for remover in removers:
                remover()

        def ended_by_server() -> None:
            end(lost=wanted)

        def started(result: JsonValue) -> None:
            if not wanted:
                routes.give_up(call, result, unsubscribe_method)
            elif _valid_id(result):
                removers.append(routes.add(call, result, receive))
                removers.append(self._open.add(result, ended_by_server))
                if ended is not None:
                    remove()

        def arrived(result: JsonValue) -> None:
            nonlocal ended
            if ended is not None and wanted:
                # An earlier connection ended while this call waited for one.
                ended = None
                removers.append(self._transport.on_end(connection_ended))
            started(result)

        start = _SubscriptionCall(params, arrived)
        try:
            answer = await self._transport.request(subscribe_method, start)
            if not _valid_id(answer):
                raise ErpcInvalidResponseError("ERPC returned an invalid subscription id")
            subscription_id: SubscriptionId = answer
            started(answer)  # A transport of your own may not have done it.
            # The caller has its subscription before the listener runs.
            asyncio.get_running_loop().call_soon(deliver_held)
        except BaseException:
            # Also when the caller cancels the wait. The answer may still come, or has just come.
            wanted, on_server = False, start.result if ended is None else None
            end(False)
            routes.give_up(call, on_server, unsubscribe_method)
            raise

        def unsubscribed(result: JsonValue) -> None:
            if result is True:
                end(False)
                # Also one that started while the request was on its way.
                for end_one in tuple(self._open.pop(subscription_id, ())):
                    end_one()

        async def unsubscribe() -> bool:
            nonlocal wanted
            wanted = False
            if not delivered or len(self._open.get(subscription_id, ())) > 1:
                # What is being delivered at this moment goes to the program before the end.
                await asyncio.sleep(0)
            # The next connection may use this id for another subscription.
            if ended is not None:
                return True
            if len(self._open[subscription_id]) > 1:
                end(False)
                return True
            result: JsonValue = None
            params = _SubscriptionCall([subscription_id], unsubscribed)
            try:
                result = await self._transport.request(unsubscribe_method, params)
                params.finish(result)
            except ErpcError:
                if ended is None or ended.lost:
                    raise
            # The last notification, or ``close``, may have come before the answer.
            if ended is not None:
                return True
            if not isinstance(result, bool):
                raise ErpcInvalidResponseError("ERPC returned an invalid unsubscribe result")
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
        return await self._numeric_subscribe(
            "accountSubscribe", _with_options(address, options), "accountUnsubscribe", listener
        )

    async def transaction_subscribe(
        self,
        filter: dict[str, JsonValue],
        options: dict[str, JsonValue] | None = None,
        *,
        listener: SubscriptionListener | None = None,
    ) -> RpcSubscription[int]:
        return await self._numeric_subscribe(
            "transactionSubscribe",
            _with_options(filter, options),
            "transactionUnsubscribe",
            listener,
        )

    async def program_subscribe(
        self,
        program: str,
        options: dict[str, JsonValue] | None = None,
        *,
        listener: SubscriptionListener | None = None,
    ) -> RpcSubscription[int]:
        """Receive ``{"context", "value": {"pubkey", "account"}}`` for each changed account.

        The options have the filters of ``getProgramAccounts``, such as
        ``{"filters": [{"dataSize": 165}]}`` for the accounts of 165 bytes.
        """
        return await self._numeric_subscribe(
            "programSubscribe", _with_options(program, options), "programUnsubscribe", listener
        )

    async def logs_subscribe(
        self,
        filter: Literal["all", "allWithVotes"] | dict[str, JsonValue],
        options: dict[str, JsonValue] | None = None,
        *,
        listener: SubscriptionListener | None = None,
    ) -> RpcSubscription[int]:
        """Receive ``{"context", "value": {"signature", "err", "logs"}}`` for each transaction.

        ``{"mentions": [address]}`` selects the transactions that mention one address.
        """
        return await self._numeric_subscribe(
            "logsSubscribe", _with_options(filter, options), "logsUnsubscribe", listener
        )

    async def signature_subscribe(
        self,
        signature: str,
        options: dict[str, JsonValue] | None = None,
        *,
        listener: SubscriptionListener | None = None,
    ) -> RpcSubscription[int]:
        """Receive ``{"context", "value": {"err"}}`` once, and then the subscription ends.

        ``err`` is None when the transaction succeeded. With the option
        ``enableReceivedNotification`` a ``value`` of ``"receivedSignature"`` may come first.
        """
        return await self._numeric_subscribe(
            "signatureSubscribe",
            _with_options(signature, options),
            "signatureUnsubscribe",
            listener,
            _is_signature_result,
        )

    async def slot_subscribe(
        self, *, listener: SubscriptionListener | None = None
    ) -> RpcSubscription[int]:
        """Receive ``{"slot", "parent", "root"}`` for each slot."""
        return await self._numeric_subscribe("slotSubscribe", [], "slotUnsubscribe", listener)

    async def root_subscribe(
        self, *, listener: SubscriptionListener | None = None
    ) -> RpcSubscription[int]:
        """Receive the number of each new root slot."""
        return await self._numeric_subscribe("rootSubscribe", [], "rootUnsubscribe", listener)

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
        is_last: Callable[[JsonValue], bool] | None = None,
    ) -> RpcSubscription[int]:
        result = await self._subscribe(
            subscribe_method, params, unsubscribe_method, listener, is_last
        )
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
