"""Each notification goes to its subscription, however many others there are."""

from __future__ import annotations

import asyncio
import itertools
from collections.abc import Callable
from typing import Any

import pytest

from erpc_sdk import EthereumSubscriptions, RpcSubscription, SolanaSubscriptions
from erpc_sdk._subscription_routes import _Routes
from erpc_sdk._websocket_transport import NotificationListener, _notify, _SubscriptionCall
from erpc_sdk.subscriptions import WebSocketJsonRpcTransport
from erpc_sdk.types import DEFAULT_REQUEST_OPTIONS, JsonRpcParams, JsonValue, RequestOptions


class _Transport(WebSocketJsonRpcTransport):
    """Answers as the connection does, with a new id each time. The test sends notifications."""

    def __init__(self, before_the_answer: Callable[[], object] = lambda: None) -> None:
        super().__init__("ws://127.0.0.1/", "", 5)
        self._ids_of_subscriptions = itertools.count()
        self._before_the_answer = before_the_answer

    async def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        if method == "eth_unsubscribe":
            return True
        subscription_id = _Id(next(self._ids_of_subscriptions))
        await asyncio.sleep(0)  # The calls that start with this one send their requests first.
        self._before_the_answer()
        if isinstance(params, _SubscriptionCall):
            params.finish(subscription_id)
        return subscription_id

    def notify(self, subscription_id: str, value: JsonValue) -> None:
        params: JsonValue = {"subscription": subscription_id, "result": value}
        for listener in tuple(self._listeners):
            _notify(listener, {"method": "eth_subscription", "params": params})


class _Id(str):
    """An id that counts how often anything looks at it."""

    looks = 0

    def __hash__(self) -> int:
        _Id.looks += 1
        return str.__hash__(self)

    def __eq__(self, other: object) -> bool:
        _Id.looks += 1
        return str.__eq__(self, other)

    def __ne__(self, other: object) -> bool:
        _Id.looks += 1
        return str.__ne__(self, other)


async def _looks_for_each(count: int) -> float:
    """Start many subscriptions at once, receive with each before and after, and end them."""

    def notify_all(value: str) -> None:
        for number in range(count):
            transport.notify(_Id(number), value)

    early = iter(["early"])
    transport = _Transport(lambda: [notify_all(value) for value in early])
    subscriptions = EthereumSubscriptions(transport)
    before = _Id.looks
    started: list[RpcSubscription[str]] = await asyncio.gather(
        *(subscriptions.subscribe("newHeads") for _ in range(count))
    )
    listeners = transport._end_listeners
    await asyncio.sleep(0)
    notify_all("late")
    for value in ("early", "late"):
        assert [await anext(subscription) for subscription in started] == [value] * count
    assert [await subscription.unsubscribe() for subscription in started] == [True] * count
    assert transport._end_listeners is listeners  # A new set each time would be a copy of all.
    assert not transport._listeners and not listeners
    return (_Id.looks - before) / count


async def test_the_work_for_one_subscription_does_not_grow_with_the_number_of_others() -> None:
    assert await _looks_for_each(200) < 1.5 * await _looks_for_each(20)


async def test_only_what_a_call_needs_is_kept_while_others_start() -> None:
    transport = _Transport()
    routes = _Routes(transport)
    received: list[JsonValue] = []
    calls = [routes.add_call(), routes.add_call()]
    for number in range(99):
        transport.notify("same", number)
        transport.notify(f"other {number}", number)
        calls.append(routes.add_call())
        routes.end_call(calls.pop(0))
    assert sum(1 + len(values) for values in routes._early.values()) < 10
    remove = routes.add(calls[0], "same", received.append)
    routes.end_call(calls[1])
    transport.notify("same", "live")
    assert received == [98, "live"]
    assert not routes._early
    remove()
    assert not transport._listeners


async def test_a_transport_that_wraps_its_listeners_gives_each_notification_once() -> None:
    class Wrapping(_Transport):
        def on_notification(self, listener: NotificationListener) -> Callable[[], None]:
            return super().on_notification(lambda notification: listener(notification))

    transport = Wrapping()
    routes = _Routes(transport)
    received: list[JsonValue] = []
    remove = [routes.add(routes.add_call(), name, received.append) for name in ("one", "two")]
    transport.notify("one", "news")
    assert received == ["news"]
    for remove_one in remove:
        remove_one()
    assert not transport._listeners


async def test_a_transport_that_goes_on_after_close_gives_its_notifications() -> None:
    transport = _Transport()
    routes = _Routes(transport)
    received: list[JsonValue] = []
    waiting = routes.add_call()
    await transport.close()
    routes.add(routes.add_call(), "same", received.append)
    transport.notify("same", "news")
    routes.end_call(waiting)
    transport.notify("same", "more")
    assert received == ["news", "more"]


def _news(subscription_id: int, value: JsonValue) -> object:
    return {"params": {"subscription": subscription_id, "result": value}}


class _OwnTransport:
    """One that a program may have. It calls its listeners in the order in which they came."""

    def __init__(self) -> None:
        self.connect()

    def connect(self) -> None:
        """Start again without listeners and without a word, as a node counts from 0 again."""
        self.listeners: list[Callable[[Any], object]] = []
        self.ids = itertools.count()

    async def request(self, *_: object) -> JsonValue:
        return next(self.ids)

    def on_notification(self, listener: Callable[[Any], object]) -> Callable[[], None]:
        listeners = self.listeners
        listeners.append(listener)
        return lambda: listeners.remove(listener)

    def notify(self, notification: object) -> None:
        for listener in tuple(self.listeners):
            listener(notification)


class _ExtendedTransport(_OwnTransport, WebSocketJsonRpcTransport):
    """The same, as an extension of the class of the SDK."""

    def __init__(self) -> None:
        WebSocketJsonRpcTransport.__init__(self, "ws://127.0.0.1/", "", 5)
        self.connect()


@pytest.mark.parametrize("own", [_OwnTransport, _ExtendedTransport])
async def test_a_subscription_of_a_lost_connection_gets_nothing_from_the_next(
    own: Callable[[], Any],
) -> None:
    transport = own()
    subscriptions = SolanaSubscriptions(transport)
    received: list[tuple[str, JsonValue]] = []

    async def subscribe(name: str) -> RpcSubscription[int]:
        subscription = await subscriptions.slot_subscribe(
            listener=lambda value: received.append((name, value))
        )
        await asyncio.sleep(0)
        return subscription

    started = [await subscribe("first")]
    subscriptions.on_notification(lambda _: received.append(("every", None)))
    started.append(await subscribe("second"))
    transport.notify(_news(0, "before"))
    transport.connect()
    started += [await subscribe("third"), await subscribe("fourth")]
    transport.notify(_news(0, "after"))
    transport.notify(_news(1, "last"))
    assert received == [
        ("first", "before"),
        ("every", None),
        ("third", "after"),
        ("fourth", "last"),
    ]
    assert [subscription._queue.qsize() for subscription in started] == [1, 0, 1, 1]
    assert await started[2].unsubscribe()


@pytest.mark.parametrize(
    "notification",
    [
        {},
        {"params": [0]},
        {"params": {"subscription": 0}},
        {"params": {"result": "news"}},
        {"params": {"subscription": False, "result": "news"}},
        {"params": {"subscription": [0], "result": "news"}},
    ],
)
async def test_a_notification_without_a_subscription_or_a_result_is_left_out(
    notification: Any,
) -> None:
    transport: Any = _OwnTransport()
    subscription = await SolanaSubscriptions(transport).slot_subscribe()
    await asyncio.sleep(0)
    transport.notify(notification)
    assert subscription._queue.empty()


async def test_an_async_listener_runs() -> None:
    received: asyncio.Queue[JsonValue] = asyncio.Queue()
    transport = _Transport()
    subscription = await EthereumSubscriptions(transport).subscribe(
        "newHeads", listener=received.put
    )
    transport.notify(subscription.id, "news")
    async with asyncio.timeout(5):
        assert await received.get() == "news"


async def test_a_call_gets_nothing_that_came_on_an_earlier_connection() -> None:
    transport: Any = _Transport()
    routes = _Routes(transport)
    received: list[JsonValue] = []
    call = routes.add_call()
    for number in range(3):
        transport._connection = object()
        transport.notify("same", number)
    routes.add(call, "same", received.append)
    assert received == [2]


async def test_a_call_that_is_cancelled_as_its_connection_ends_leaves_nothing_to_end() -> None:
    class Lost(_Transport):
        async def request(
            self,
            method: str,
            params: JsonRpcParams | None = None,
            options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
        ) -> JsonValue:
            assert isinstance(params, _SubscriptionCall)
            params.finish(7)
            self._end_subscriptions(lost=True)
            raise asyncio.CancelledError

        def _send_only(self, method: str, params: list[JsonValue]) -> None:
            pytest.fail("The next connection may have given this id to another one.")

    with pytest.raises(asyncio.CancelledError):
        await SolanaSubscriptions(Lost()).slot_subscribe()
