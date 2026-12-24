"""Equal subscriptions of a connection share an id, and the server ends them together."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Coroutine
from contextlib import asynccontextmanager
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection, serve

from erpc_sdk import (
    ErpcClient,
    ErpcClientConfig,
    ErpcTimeoutError,
    ErpcTransportError,
    RpcEndpointConfig,
    RpcSubscription,
    SolanaSubscriptions,
)
from erpc_sdk.subscriptions import WebSocketJsonRpcTransport
from erpc_sdk.types import JsonValue

_OPEN = {"result": 7}  # A Solana node gives equal subscriptions of a connection the same id.
_ENDED = {"result": True}
_UNKNOWN_ID = {"error": {"code": -32602, "message": "Invalid subscription id."}}
_NEWS = {"method": "notification", "params": {"subscription": 7, "result": "news"}}


class _Node:
    """A server that sends what the test says, and when."""

    def __init__(self) -> None:
        self.connections: list[ServerConnection] = []
        self._requests: asyncio.Queue[int] = asyncio.Queue()

    async def serve(self, connection: ServerConnection) -> None:
        self.connections.append(connection)
        async for raw in connection:
            self._requests.put_nowait(json.loads(raw)["id"])

    async def gets(self, call: Coroutine[Any, Any, Any]) -> tuple[asyncio.Task[Any], int]:
        """Start the call, and return it with the id of its request."""
        return asyncio.create_task(call), await self._requests.get()

    def send(self, *messages: dict[str, Any]) -> None:
        """Send the messages in one TCP write, so that they arrive together."""
        connection = self.connections[0]
        for message in messages:
            connection.protocol.send_text(json.dumps(message).encode())
        connection.transport.write(b"".join(connection.protocol.data_to_send()))

    async def opens(self, subscriptions: SolanaSubscriptions) -> RpcSubscription[int]:
        starting, request = await self.gets(subscriptions.slot_subscribe())
        self.send({"id": request} | _OPEN)
        return await starting


@asynccontextmanager
async def _connected(node: _Node) -> AsyncIterator[tuple[SolanaSubscriptions, Any]]:
    async with asyncio.timeout(5), serve(node.serve, "127.0.0.1", 0) as server:
        url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}/"
        transport = WebSocketJsonRpcTransport(url, "", 5, direct=True)
        yield SolanaSubscriptions(transport), transport
        await transport.close()


async def _until_it_ends(subscription: RpcSubscription[int]) -> list[JsonValue]:
    values: list[JsonValue] = []
    try:
        async for value in subscription:
            values.append(value)
    except ErpcTransportError:
        return [*values, "lost"]
    return [*values, "end"]


@pytest.mark.parametrize("together", [True, False], ids=["together", "one-by-one"])
async def test_only_what_the_server_knew_by_then_ends_with_an_equal_subscription(
    together: bool,
) -> None:
    node = _Node()
    async with _connected(node) as (subscriptions, _):
        first = await node.opens(subscriptions)
        before, request_before = await node.gets(subscriptions.slot_subscribe())
        unsubscribing, request = await node.gets(first.unsubscribe())
        after, request_after = await node.gets(subscriptions.slot_subscribe())
        messages = [
            {"id": request_before} | _OPEN,
            {"id": request} | _ENDED,
            {"id": request_after} | _OPEN,
            _NEWS,
        ]
        if together:
            node.send(*messages)
        else:
            for message in messages:
                node.send(message)
                await asyncio.sleep(0.01)
        assert await unsubscribing is True
        assert await _until_it_ends(first) == ["end"]
        assert await _until_it_ends(await before) == ["lost"]
        open_one = await after
        node.send(_NEWS)
        assert [await anext(open_one), await anext(open_one)] == ["news", "news"]


async def test_an_equal_subscription_of_another_object_goes_on() -> None:
    node = _Node()
    async with _connected(node) as (subscriptions, transport):
        first = await node.opens(subscriptions)
        second = await node.opens(SolanaSubscriptions(transport))
        # Only a request would end both, and the node has nothing to answer.
        assert await first.unsubscribe() is True
        node.send(_NEWS)
        assert await _until_it_ends(first) == ["end"]
        assert await anext(second) == "news"
        unsubscribing, request = await node.gets(second.unsubscribe())
        node.send({"id": request} | _ENDED)
        assert await unsubscribing is True


async def test_a_subscription_ends_with_an_equal_one_while_its_request_is_still_being_sent() -> (
    None
):
    node = _Node()
    async with _connected(node) as (subscriptions, transport):
        first = await node.opens(subscriptions)
        unsubscribing, request = await node.gets(first.unsubscribe())
        # The buffer of the connection is full, so the call that sends waits.
        transport._connection.pause_writing()
        starting, request_of_second = await node.gets(subscriptions.slot_subscribe())
        arrived = asyncio.Event()
        transport.on_notification(lambda _: arrived.set())
        node.send({"id": request_of_second} | _OPEN, {"id": request} | _ENDED, _NEWS)
        await arrived.wait()
        transport._connection.resume_writing()
        assert await unsubscribing is True
        assert await _until_it_ends(first) == ["end"]
        assert await _until_it_ends(await starting) == ["lost"]


async def test_a_subscription_that_the_program_gave_up_does_not_count_as_open() -> None:
    node = _Node()
    async with _connected(node) as (subscriptions, _):
        first = await node.opens(subscriptions)
        starting, request = await node.gets(subscriptions.slot_subscribe())
        starting.cancel()
        with pytest.raises(asyncio.CancelledError):
            await starting
        node.send({"id": request} | _OPEN, _NEWS)
        assert await anext(first) == "news"
        # So the server has to end it.
        unsubscribing, request = await node.gets(first.unsubscribe())
        node.send({"id": request} | _ENDED)
        assert await unsubscribing is True


async def test_nothing_is_kept_for_a_call_that_is_not_sent() -> None:
    node = _Node()
    async with _connected(node) as (subscriptions, transport):
        first = await node.opens(subscriptions)
        for coroutine in (subscriptions.slot_subscribe(), first.unsubscribe()):
            call = asyncio.create_task(coroutine)
            await asyncio.sleep(0)  # The next step would send the request.
            call.cancel()
            with pytest.raises(asyncio.CancelledError):
                await call
        not_json: Any = b"address"
        with pytest.raises(TypeError):
            await subscriptions.account_subscribe(not_json)
        assert not transport._subscription_calls


async def test_unsubscribe_succeeds_when_the_server_ended_it_with_an_equal_one() -> None:
    node = _Node()
    async with _connected(node) as (subscriptions, _):
        first = await node.opens(subscriptions)
        given_up, request_of_first = await node.gets(first.unsubscribe())
        given_up.cancel()
        second = await node.opens(subscriptions)
        assert await first.unsubscribe() is True
        unsubscribing, request_of_second = await node.gets(second.unsubscribe())
        node.send({"id": request_of_first} | _ENDED, {"id": request_of_second} | _UNKNOWN_ID)
        assert await unsubscribing is True
        assert await _until_it_ends(second) == ["end"]


@pytest.mark.parametrize(
    ("time_limit", "stopped", "full"),
    [
        (5, asyncio.CancelledError, False),
        (5, asyncio.CancelledError, True),
        (0.01, ErpcTimeoutError, False),
    ],
    ids=["cancelled", "cancelled-while-it-waits-for-room", "timed-out"],
)
@pytest.mark.parametrize(
    ("answer", "ends"),
    [
        (_ENDED, True),
        ({"result": False}, False),
        (_UNKNOWN_ID, False),
        (_UNKNOWN_ID | _ENDED, False),
    ],
    ids=["true", "false", "error", "both"],
)
async def test_the_answer_to_unsubscribe_counts_also_when_nobody_waits_for_it(
    answer: dict[str, Any],
    ends: bool,
    time_limit: float,
    stopped: type[BaseException],
    full: bool,
) -> None:
    node = _Node()
    async with _connected(node) as (subscriptions, transport):
        first = await node.opens(subscriptions)
        transport._timeout = time_limit
        if full:
            # The buffer of the connection takes the request, and the call waits for it to empty.
            transport._connection.pause_writing()
        unsubscribing, request = await node.gets(first.unsubscribe())
        if stopped is asyncio.CancelledError:
            unsubscribing.cancel()
        with pytest.raises(stopped):
            await unsubscribing
        if full:
            transport._connection.resume_writing()
        transport._timeout = 5
        node.send({"id": request} | answer, _NEWS)
        if ends:
            assert await _until_it_ends(first) == ["end"]
        else:
            assert await anext(first) == "news"
        assert not transport._subscription_calls


async def test_no_listener_starts_after_another_one_has_closed_the_client() -> None:
    async def listener(value: JsonValue) -> None:
        heard.append(value)
        await client.close()
        heard.append("closed")

    heard: list[JsonValue] = []
    node = _Node()
    async with asyncio.timeout(5), serve(node.serve, "127.0.0.1", 0) as server:
        url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}/"
        endpoint = RpcEndpointConfig("http://127.0.0.1/", websocket_url=url)
        client = ErpcClient(ErpcClientConfig(solana_rpc=endpoint))
        subscribing = client.solana.subscriptions.slot_subscribe(listener=listener)
        starting, request = await node.gets(subscribing)
        node.send({"id": request} | _OPEN, _NEWS, _NEWS, _NEWS)
        assert await _until_it_ends(await starting) == ["news", "news", "news", "end"]
        while len(heard) < 6:
            await asyncio.sleep(0)
        assert heard == ["news"] * 3 + ["closed"] * 3
