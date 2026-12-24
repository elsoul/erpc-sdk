"""The Solana subscriptions with a name of their own, and the end of the signature one."""

from __future__ import annotations

import asyncio
import json
import re
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, nullcontext
from pathlib import Path
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection, serve

from erpc_sdk import (
    ErpcClient,
    ErpcClientConfig,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    ErpcTimeoutError,
    ErpcTransportError,
    SolanaSubscriptions,
)
from erpc_sdk._websocket_transport import _notify
from erpc_sdk.subscriptions import SubscriptionListener, WebSocketJsonRpcTransport
from erpc_sdk.types import DEFAULT_REQUEST_OPTIONS, JsonRpcParams, JsonValue, RequestOptions

_ROOT = Path(__file__).resolve().parents[3]
_FIXTURE = json.loads(
    (_ROOT / "registry" / "fixtures" / "solana-subscription-cases.json").read_text()
)
_CASES = {case["caseId"]: case for case in _FIXTURE["cases"]}
_ARRIVAL = pytest.mark.parametrize(
    "with_the_answer", [True, False], ids=["with-the-answer", "after-the-answer"]
)
_ID = 7


def _notification(value: Any) -> dict[str, Any]:
    params = {"subscription": _ID, "result": value}
    return {"jsonrpc": "2.0", "method": "notification", "params": params}


class _Node:
    """Sends the notifications of one case, and ends the subscription as a Solana node does."""

    def __init__(self, case: dict[str, Any]) -> None:
        self.received: list[tuple[str, Any]] = []
        self.may_notify = asyncio.Event()
        self._case = case

    async def serve(self, connection: ServerConnection) -> None:
        async for raw in connection:
            request = json.loads(raw)
            self.received.append((request["method"], request.get("params")))
            answer: dict[str, Any] = {"jsonrpc": "2.0", "id": request["id"]}
            if request["method"] == self._case["subscribe"]:
                await connection.send(json.dumps(answer | {"result": _ID}))
                await self.may_notify.wait()
                for value in self._case["notifications"]:
                    await connection.send(json.dumps(_notification(value)))
            elif "ends" in self._case:
                error = {"code": -32602, "message": "Invalid subscription id."}
                await connection.send(json.dumps(answer | {"error": error}))
            else:
                await connection.send(json.dumps(answer | {"result": True}))


@asynccontextmanager
async def _connected(node: _Node) -> AsyncIterator[SolanaSubscriptions]:
    async with asyncio.timeout(10), serve(node.serve, "127.0.0.1", 0) as server:
        url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}/"
        subscriptions = SolanaSubscriptions(WebSocketJsonRpcTransport(url, "", 5, direct=True))
        try:
            yield subscriptions
        finally:
            await subscriptions.close()


def _python_name(wire_name: str) -> str:
    return re.sub("([A-Z])", r"_\1", wire_name).lower()


@_ARRIVAL
@pytest.mark.parametrize("case", _CASES.values(), ids=_CASES)
async def test_a_named_subscription_does_what_every_language_does(
    case: dict[str, Any], with_the_answer: bool
) -> None:
    node = _Node(case)
    if with_the_answer:
        node.may_notify.set()
    async with _connected(node) as subscriptions:
        listened: list[Any] = []
        subscribe = getattr(subscriptions, _python_name(case["subscribe"]))
        subscription = await subscribe(**case["call"], listener=listened.append)
        node.may_notify.set()
        received = [await anext(subscription) for _ in range(case["delivered"])]
        if "ends" in case:
            received += [value async for value in subscription]
        assert received == listened == case["notifications"]
        assert await subscription.unsubscribe() is True
        assert [value async for value in subscription] == []
    unsubscribed = [] if "ends" in case else [(case["unsubscribe"], [_ID])]
    assert node.received == [(case["subscribe"], case["params"]), *unsubscribed]


_CONTEXT: dict[str, Any] = {"context": {"slot": 388000001}}
_RECEIVED = _CONTEXT | {"value": "receivedSignature"}
_RESULT = _CONTEXT | {"value": {"err": None}}
_UNKNOWN = _CONTEXT | {"value": {"stage": "new"}}
_LOST = object()
_UNKNOWN_ID = ErpcJsonRpcError(-32602, "Invalid subscription id.")


class _ScriptedTransport(WebSocketJsonRpcTransport):
    """A connection on which the test says what arrives, and when.

    The server no longer knows the subscription when the program unsubscribes from it, unless
    the test has another answer.
    """

    def __init__(
        self, with_subscribe: list[Any], with_unsubscribe: list[Any], answer: Any = _UNKNOWN_ID
    ) -> None:
        super().__init__("ws://127.0.0.1/", "", 5)
        self.sent: list[str] = []
        self._arrives = {True: with_subscribe, False: with_unsubscribe}
        self._answer = answer

    async def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        self.sent.append(method)
        subscribes = method.endswith("Subscribe")
        self.arrive(self._arrives[subscribes])
        if not subscribes and isinstance(self._answer, Exception):
            raise self._answer
        return _ID if subscribes else self._answer

    def arrive(self, events: list[Any]) -> None:
        for event in events:
            if event is _LOST:
                self._end_subscriptions(lost=True)
            else:
                for listener in tuple(self._listeners):
                    _notify(listener, _notification(event))


@_ARRIVAL
@pytest.mark.parametrize(
    ("events", "delivered", "lost"),
    [
        ([_RECEIVED, _RESULT, _RESULT], 2, False),
        ([_UNKNOWN, _RESULT, _LOST], 2, False),
        ([_RECEIVED, _LOST], 1, True),
    ],
    ids=["more-after-the-result", "lost-after-the-result", "lost-before-the-result"],
)
async def test_only_the_result_of_a_transaction_ends_its_subscription(
    events: list[Any], delivered: int, lost: bool, with_the_answer: bool
) -> None:
    transport = _ScriptedTransport(events if with_the_answer else [], [])
    listened: list[Any] = []

    def listener(value: Any) -> None:
        listened.append(value)
        raise RuntimeError("A listener that fails changes nothing.")

    subscription = await SolanaSubscriptions(transport).signature_subscribe("s", listener=listener)
    if not with_the_answer:
        await asyncio.sleep(0)
        transport.arrive(events)
    received = []
    async with asyncio.timeout(5):
        with pytest.raises(ErpcTransportError) if lost else nullcontext():
            async for value in subscription:
                received.append(value)
        assert received == listened == events[:delivered]
        assert await subscription.unsubscribe() is True
    assert transport.sent == ["signatureSubscribe"]


@pytest.mark.parametrize(
    "answer",
    [_UNKNOWN_ID, ErpcTransportError("The connection was lost."), ErpcTimeoutError(5), False, "?"],
    ids=["unknown", "lost", "none", "false", "invalid"],
)
async def test_unsubscribing_succeeds_when_the_result_arrives_in_that_moment(answer: Any) -> None:
    transport = _ScriptedTransport([], [_RESULT, _LOST], answer)
    subscription = await SolanaSubscriptions(transport).signature_subscribe("s")
    await asyncio.sleep(0)
    assert await subscription.unsubscribe() is True
    assert [value async for value in subscription] == [_RESULT]


async def test_the_answer_to_unsubscribe_counts_when_the_connection_is_lost_in_that_moment() -> (
    None
):
    transport = _ScriptedTransport([], [_LOST], True)
    subscription = await SolanaSubscriptions(transport).slot_subscribe()
    await asyncio.sleep(0)
    assert await subscription.unsubscribe() is True
    assert [value async for value in subscription] == []


async def test_the_program_has_its_subscription_before_the_listener_runs() -> None:
    def listener(_: Any) -> None:
        seen.append(subscription)

    seen: list[Any] = []
    subscription = None
    transport = _ScriptedTransport([_RECEIVED], [])
    subscription = await SolanaSubscriptions(transport).slot_subscribe(listener=listener)
    assert await anext(subscription) == _RECEIVED
    assert seen == [subscription]


_LISTENER = pytest.mark.parametrize("asynchronous", [False, True], ids=["plain", "async"])


def _listener(asynchronous: bool, heard: list[Any]) -> SubscriptionListener:
    async def later(value: Any) -> None:
        heard.append(value)

    return later if asynchronous else heard.append


@pytest.mark.parametrize(
    ("others", "then"), [(0, []), (1, []), (1, [_LOST])], ids=["alone", "an-equal-one", "lost"]
)
@_LISTENER
async def test_the_listener_gets_what_has_arrived_before_unsubscribe_returns(
    asynchronous: bool, others: int, then: list[Any]
) -> None:
    heard: list[Any] = []
    transport = _ScriptedTransport([_RECEIVED, _UNKNOWN, *then], [], True)
    subscriptions = SolanaSubscriptions(transport)
    for _ in range(others):
        await subscriptions.slot_subscribe()
    subscription = await subscriptions.slot_subscribe(listener=_listener(asynchronous, heard))
    assert await subscription.unsubscribe() is True
    assert heard == [_RECEIVED, _UNKNOWN]
    assert [await anext(subscription), await anext(subscription)] == [_RECEIVED, _UNKNOWN]
    # While an equal one is open, and after a loss, no request is needed.
    assert transport.sent[others + 1 :] == ([] if others else ["slotUnsubscribe"])


@_LISTENER
async def test_no_listener_is_called_after_close(asynchronous: bool) -> None:
    heard: list[Any] = []
    subscriptions = SolanaSubscriptions(_ScriptedTransport([_RECEIVED], []))
    subscription = await subscriptions.slot_subscribe(listener=_listener(asynchronous, heard))
    await subscriptions.close()
    assert [value async for value in subscription] == [_RECEIVED]
    await asyncio.sleep(0)
    assert heard == []
    # A transport of your own may work again after it.
    again = await subscriptions.slot_subscribe(listener=_listener(asynchronous, heard))
    assert await anext(again) == _RECEIVED
    await asyncio.sleep(0)
    assert heard == [_RECEIVED]


async def test_closing_a_client_stops_the_listeners_of_all_chains_at_once() -> None:
    class Closing(_ScriptedTransport):
        async def close(self) -> None:
            closed.append(self)
            # This takes a moment, in which the other connections still bring notifications.
            for transport in transports:
                transport.arrive([_UNKNOWN])

    heard: list[Any] = []
    closed: list[Closing] = []
    transports: list[Closing] = []
    client = ErpcClient(ErpcClientConfig("test-key"))
    for chain in (client.solana, client.ethereum, client.base, client.avalanche):
        transports.append(Closing([_RECEIVED], []))
        subscriptions = SolanaSubscriptions(transports[-1])
        object.__setattr__(chain, "subscriptions", subscriptions)
        await subscriptions.slot_subscribe(listener=heard.append)
    await asyncio.sleep(0)
    await client.close()
    assert heard == [_RECEIVED] * 4
    assert closed == transports


@pytest.mark.skipif(sys.version_info < (3, 12), reason="This Python has no eager tasks.")
async def test_a_subscription_that_a_listener_ends_still_gets_the_same_notification() -> None:
    async def listener(_: Any) -> None:
        await asyncio.gather(*(other.unsubscribe() for other in others))

    # The listener runs at once, while the notification is still being given to the others.
    asyncio.get_running_loop().set_task_factory(asyncio.eager_task_factory)
    transport = _ScriptedTransport([], [])
    subscriptions = SolanaSubscriptions(transport)
    others = [await subscriptions.slot_subscribe() for _ in range(20)]
    await subscriptions.slot_subscribe(listener=listener)
    await asyncio.sleep(0)
    transport.arrive([_RECEIVED])
    for other in others:
        assert [value async for value in other] == [_RECEIVED]


async def test_a_subscription_that_is_lost_with_its_answer_does_not_count_as_open() -> None:
    events = [_LOST]
    transport = _ScriptedTransport(events, [])
    subscriptions = SolanaSubscriptions(transport)
    await subscriptions.slot_subscribe()
    events.clear()
    # The next connection gives the same id to this one, so the server has to end it.
    second = await subscriptions.slot_subscribe()
    with pytest.raises(ErpcJsonRpcError):
        await second.unsubscribe()
    assert transport.sent[-1] == "slotUnsubscribe"


@pytest.mark.parametrize(
    ("answer", "error"), [(_UNKNOWN_ID, ErpcJsonRpcError), ("?", ErpcInvalidResponseError)]
)
async def test_an_error_of_the_server_while_unsubscribing_is_raised(
    answer: Any, error: type[Exception]
) -> None:
    transport = _ScriptedTransport([_RECEIVED], [], answer)
    subscription = await SolanaSubscriptions(transport).signature_subscribe("s")
    with pytest.raises(error):
        await subscription.unsubscribe()


async def test_a_server_that_does_not_unsubscribe_gives_false() -> None:
    transport = _ScriptedTransport([], [], False)
    subscription = await SolanaSubscriptions(transport).slot_subscribe()
    assert await subscription.unsubscribe() is False
    transport.arrive([_RECEIVED])
    assert await anext(subscription) == _RECEIVED


async def test_two_equal_subscriptions_both_get_the_result_that_ends_them() -> None:
    transport = _ScriptedTransport([], [])
    subscriptions = SolanaSubscriptions(transport)
    both = [await subscriptions.signature_subscribe("s") for _ in range(2)]
    await asyncio.sleep(0)
    transport.arrive([_RESULT])
    async with asyncio.timeout(5):
        for subscription in both:
            assert [value async for value in subscription] == [_RESULT]


async def test_a_listener_that_fails_keeps_no_subscription_open() -> None:
    calls: list[bool] = []

    def fails(lost: bool) -> None:
        calls.append(lost)
        raise RuntimeError("An error of the program.")

    transport = _ScriptedTransport([], [])
    transport.on_end(fails)
    subscription = await SolanaSubscriptions(transport).slot_subscribe()
    transport.arrive([_LOST, _LOST])
    assert calls == [True]
    with pytest.raises(ErpcTransportError):
        await anext(subscription)


async def test_a_raw_subscription_does_not_end_by_itself() -> None:
    transport = _ScriptedTransport([_RESULT], [])
    subscription = await SolanaSubscriptions(transport).raw_subscribe(
        "signatureSubscribe", ["s"], "signatureUnsubscribe"
    )
    assert await anext(subscription) == _RESULT
    with pytest.raises(ErpcJsonRpcError):
        await subscription.unsubscribe()
    assert transport.sent == ["signatureSubscribe", "signatureUnsubscribe"]
