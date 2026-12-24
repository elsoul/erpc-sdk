"""The server ends what it started for a call that the program gave up."""

from __future__ import annotations

import asyncio
import gc
import json
import os
import struct
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from socket import SO_LINGER, SOL_SOCKET
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection, serve

from erpc_sdk import ErpcTimeoutError, ErpcTransportError, SolanaSubscriptions
from erpc_sdk.subscriptions import NotificationListener, WebSocketJsonRpcTransport

_NEWS = {"method": "notification", "params": {"subscription": 7, "result": "news"}}


class _Node:
    """A server that sends what the test says, and when."""

    def __init__(self) -> None:
        self.connections: list[ServerConnection] = []
        self._requests: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

    async def serve(self, connection: ServerConnection) -> None:
        self.connections.append(connection)
        async for raw in connection:
            self._requests.put_nowait(json.loads(raw))

    async def gets(self, method: str, *params: object) -> int:
        """Return the id of the next request, which has to be this one."""
        request = await self._requests.get()
        assert [request["method"], *request.get("params", [])] == [method, *params]
        return int(request["id"])

    def send(self, *messages: dict[str, Any], and_close: bool = False) -> None:
        """Send the messages in one TCP write, so that they arrive together."""
        connection = self.connections[-1]
        for message in messages:
            connection.protocol.send_text(json.dumps(message).encode())
        if and_close:
            connection.protocol.send_close()
        connection.transport.write(b"".join(connection.protocol.data_to_send()))


class _Client(SolanaSubscriptions):
    """The subscriptions of one client, and the node that it is connected to."""

    def __init__(self, transport: WebSocketJsonRpcTransport, node: _Node) -> None:
        super().__init__(transport)
        self.transport: Any = transport
        self.node = node

    async def gives_up_slots(self) -> int:
        """Start a subscription, stop waiting for it, and return the id of its request."""
        starting = asyncio.create_task(self.slot_subscribe())
        request = await self.node.gets("slotSubscribe")
        starting.cancel()
        with pytest.raises(asyncio.CancelledError):
            await starting
        return request

    async def has_sent_nothing_else(self) -> None:
        asking = asyncio.create_task(self.raw("getSlot"))
        self.node.send({"id": await self.node.gets("getSlot"), "result": 1})
        assert await asking == 1


class _OwnTransport(WebSocketJsonRpcTransport):
    """With its own listeners, a subscription does not know of the others on the connection."""

    def on_notification(self, listener: NotificationListener) -> Callable[[], None]:
        return super().on_notification(listener)


@asynccontextmanager
async def _connected(
    transport: type[WebSocketJsonRpcTransport] = WebSocketJsonRpcTransport,
) -> AsyncIterator[_Client]:
    node = _Node()
    async with asyncio.timeout(5), serve(node.serve, "127.0.0.1", 0) as server:
        url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}/"
        client = _Client(transport(url, "", 5, direct=True), node)
        await client.transport._ensure_connection()
        yield client
        await client.close()


@pytest.mark.parametrize("how", ["cancelled", "timed-out", "cancelled-as-the-answer-comes"])
async def test_the_server_ends_a_subscription_that_the_program_gave_up(how: str) -> None:
    async with _connected() as client:
        client.transport._timeout = 0.01 if how == "timed-out" else 5
        starting = asyncio.create_task(client.slot_subscribe())
        answer = {"id": await client.node.gets("slotSubscribe"), "result": 7}
        if how == "cancelled-as-the-answer-comes":
            # The client has read the answer, and the program has not gone on yet.
            client.on_notification(lambda _: starting.cancel())
            client.node.send(answer, _NEWS)
        elif how == "cancelled":
            starting.cancel()
        with pytest.raises(ErpcTimeoutError if how == "timed-out" else asyncio.CancelledError):
            await starting
        client.transport._timeout = 5
        if how != "cancelled-as-the-answer-comes":
            client.node.send(answer)
        # Nobody waits for the answer to this.
        request = await client.node.gets("slotUnsubscribe", 7)
        client.node.send({"id": request, "error": {"code": -32602, "message": "Invalid id."}})
        starting = asyncio.create_task(client.root_subscribe())
        client.node.send({"id": await client.node.gets("rootSubscribe"), "result": 8})
        assert (await starting).id == 8
        await client.has_sent_nothing_else()


async def test_an_equal_subscription_that_the_program_starts_meanwhile_goes_on() -> None:
    async with _connected() as client:
        given_up = await client.gives_up_slots()
        starting = asyncio.create_task(client.slot_subscribe())
        again = await client.node.gets("slotSubscribe")
        # A Solana node gives both the same id, and one request would end both.
        client.node.send({"id": given_up, "result": 7}, {"id": again, "result": 7}, _NEWS)
        assert await anext(await starting) == "news"
        await client.has_sent_nothing_else()


async def test_the_server_ends_it_when_no_other_call_waits() -> None:
    async with _connected() as client:
        given_up = await client.gives_up_slots()
        starting = asyncio.create_task(client.root_subscribe())
        other = await client.node.gets("rootSubscribe")
        client.node.send({"id": given_up, "result": 7})
        await client.has_sent_nothing_else()
        client.node.send({"id": other, "result": 8})
        await client.node.gets("slotUnsubscribe", 7)
        assert (await starting).id == 8


@pytest.mark.parametrize(
    ("transport", "another"),
    [
        (WebSocketJsonRpcTransport, False),
        (WebSocketJsonRpcTransport, True),
        (_OwnTransport, False),
    ],
    ids=["same-object", "another-object", "own-transport"],
)
async def test_an_equal_subscription_that_is_open_goes_on(
    transport: type[WebSocketJsonRpcTransport], another: bool
) -> None:
    async with _connected(transport) as client:
        subscriptions = SolanaSubscriptions(client.transport) if another else client
        starting = asyncio.create_task(subscriptions.slot_subscribe())
        client.node.send({"id": await client.node.gets("slotSubscribe"), "result": 7})
        subscription = await starting
        client.node.send({"id": await client.gives_up_slots(), "result": 7}, _NEWS)
        assert await anext(subscription) == "news"
        await client.has_sent_nothing_else()


@pytest.mark.parametrize("method", ["slotSubscribe", "eth_subscribe"])
async def test_a_subscription_that_the_program_started_with_raw_goes_on(method: str) -> None:
    async with _connected() as client:
        ended = asyncio.Event()
        client.transport.on_end(lambda _: ended.set())
        starting = asyncio.create_task(client.raw(method))
        client.node.send({"id": await client.node.gets(method), "result": 7})
        assert await starting == 7
        client.node.send({"id": await client.gives_up_slots(), "result": 7})
        await client.has_sent_nothing_else()
        # The next connection has none of them.
        await client.node.connections[0].close()
        await ended.wait()
        client.node.send({"id": await client.gives_up_slots(), "result": 7})
        await client.node.gets("slotUnsubscribe", 7)


async def test_the_next_connection_is_not_asked_to_end_it() -> None:
    async def root_and_again_when_it_is_lost() -> int:
        try:
            return (await client.root_subscribe()).id
        except ErpcTransportError:
            return (await client.root_subscribe()).id

    async with _connected() as client:
        given_up = await client.gives_up_slots()
        starting = [asyncio.create_task(root_and_again_when_it_is_lost()) for _ in range(2)]
        for _ in starting:
            await client.node.gets("rootSubscribe")
        client.node.send({"id": given_up, "result": 7})
        await client.node.connections[0].close()
        for _ in starting:
            client.node.send({"id": await client.node.gets("rootSubscribe"), "result": 8})
        assert await asyncio.gather(*starting) == [8, 8]
        await client.has_sent_nothing_else()


async def test_the_client_reads_what_comes_before_the_server_closes() -> None:
    async with _connected() as client:
        given_up = await client.gives_up_slots()
        asking = asyncio.create_task(client.raw("getSlot"))
        request = await client.node.gets("getSlot")
        # The client can send nothing any more when it reads the first answer.
        answers = {"id": given_up, "result": 7}, {"id": request, "result": 1}
        client.node.send(*answers, and_close=True)
        assert await asking == 1


async def test_the_client_goes_on_while_there_is_no_room_to_write(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async with _connected() as client:
        given_up = await client.gives_up_slots()
        news = asyncio.Event()
        client.on_notification(lambda _: news.set())
        client.transport._connection.pause_writing()
        tasks = asyncio.all_tasks()
        client.node.send({"id": given_up, "result": 7}, _NEWS)
        await news.wait()
        await client.node.gets("slotUnsubscribe", 7)
        # None waits for room to write. It would still do so when the program ends.
        assert asyncio.all_tasks() <= tasks
        # The server resets the connection.
        lost = asyncio.Event()
        client.transport.on_end(lambda _: lost.set())
        server = client.node.connections[0].transport
        server.get_extra_info("socket").setsockopt(SOL_SOCKET, SO_LINGER, struct.pack("ii", 1, 0))
        server.abort()
        await lost.wait()
    gc.collect()
    assert [record for record in caplog.records if record.name == "asyncio"] == []


async def test_close_does_not_wait_for_a_server_that_does_not_read() -> None:
    async with _connected() as client:
        client.node.connections[0].transport.pause_reading()
        connection = client.transport._connection
        # The client compresses what it sends, so this must be random.
        writing = asyncio.create_task(client.raw("getSlot", [os.urandom(8_000_000).hex()]))
        while not connection.transport.get_write_buffer_size():
            await asyncio.sleep(0.01)
        async with asyncio.timeout(2):
            await client.close()
        assert connection.transport.is_closing()
        with pytest.raises(ErpcTransportError):
            await writing
        client.node.connections[0].transport.abort()
