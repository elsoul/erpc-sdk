"""Why a WebSocket could not connect."""

from __future__ import annotations

import asyncio
import gc
import json
import socket
import sys
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any

import pytest
from websockets.asyncio.client import ClientConnection
from websockets.asyncio.server import ServerConnection, serve

from erpc_sdk import (
    ErpcClient,
    ErpcClientConfig,
    ErpcTimeoutError,
    ErpcTransportError,
    RpcEndpointConfig,
)
from erpc_sdk.subscriptions import WebSocketJsonRpcTransport

KEY = "erpc-test-credential"


def _hosted(port: int) -> ErpcClientConfig:
    return ErpcClientConfig(KEY, endpoint=f"http://127.0.0.1:{port}/")


def _own(port: int, scheme: str = "ws", host: str = "127.0.0.1") -> ErpcClientConfig:
    url = f"{scheme}://{host}:{port}/?token={KEY}"
    return ErpcClientConfig(solana_rpc=RpcEndpointConfig("http://127.0.0.1/", websocket_url=url))


@asynccontextmanager
async def _answering(answer: str) -> AsyncIterator[int]:
    """The port of a server that gives one answer, and closes the connection."""

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if await reader.read(1) == b"G":  # A plain GET, and not the start of TLS.
            await reader.readuntil(b"\r\n\r\n")
        writer.write(answer.encode())
        writer.close()

    async with await asyncio.start_server(handle, "127.0.0.1", 0) as server:
        yield server.sockets[0].getsockname()[1]


@asynccontextmanager
async def _silent(
    limit: float,
) -> AsyncIterator[tuple[WebSocketJsonRpcTransport, asyncio.Event, asyncio.Event]]:
    """A transport whose server never answers. The events: it has a connection, and that is gone."""
    connecting, gone = asyncio.Event(), asyncio.Event()

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if await reader.read(1):
            connecting.set()
        await reader.read()
        gone.set()
        writer.close()

    async with asyncio.timeout(5), await asyncio.start_server(handle, "127.0.0.1", 0) as server:
        url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}/"
        yield WebSocketJsonRpcTransport(url, "", limit, direct=True), connecting, gone


async def _failure(config: ErpcClientConfig) -> ErpcTransportError:
    async with asyncio.timeout(10), ErpcClient(config) as client:
        with pytest.raises(ErpcTransportError) as caught:
            await client.solana.subscriptions.slot_subscribe()
    assert caught.value.__context__ is None and caught.value.__cause__ is None
    return caught.value


@pytest.mark.parametrize(
    ("config", "status", "text"),
    [
        (_hosted, 401, "HTTP 401; check the RPC key"),
        (_hosted, 403, "HTTP 403"),
        (_own, 401, "HTTP 401"),
        (_own, 302, "HTTP 302"),
    ],
)
async def test_a_refused_connection_gives_the_http_status(
    config: Callable[[int], ErpcClientConfig], status: int, text: str
) -> None:
    body = f"{KEY} is not a key"
    head = f"HTTP/1.1 {status} {KEY}\r\nlocation: /\r\ncontent-length: {len(body)}"
    async with _answering(f"{head}\r\n\r\n{body}") as port:
        error = await _failure(config(port))
    assert (error.http_status, error.reason) == (status, None)
    assert str(error) == f"Unable to reach ERPC WebSocket: {text}"


@pytest.mark.parametrize(("credential", "direct"), [("", False), (KEY, True)])
async def test_a_transport_without_an_rpc_key_does_not_speak_of_one(
    credential: str, direct: bool
) -> None:
    async with _answering("HTTP/1.1 401 x\r\ncontent-length: 0\r\n\r\n") as port:
        url = f"ws://127.0.0.1:{port}/"
        transport = WebSocketJsonRpcTransport(url, credential, 5, direct=direct)
        with pytest.raises(ErpcTransportError) as caught:
            await transport.request("slotSubscribe")
    assert str(caught.value) == "Unable to reach ERPC WebSocket: HTTP 401"


async def test_a_connection_without_an_answer_gives_the_reason() -> None:
    async with _answering("HTTP/1.1 4") as port:
        closed = await _failure(_own(port))
        tls = await _failure(_own(port, "wss"))
    refused = await _failure(_own(port))
    assert (closed.reason, tls.reason, refused.reason) == ("closed", "tls", "refused")
    assert closed.http_status is tls.http_status is refused.http_status is None
    assert str(refused) == "Unable to reach ERPC WebSocket: the connection was refused"


@pytest.mark.parametrize(
    ("raised", "reason", "text"),
    [
        (EOFError, "closed", ": the connection was closed before the answer was complete"),
        (ValueError, None, ""),
        (NotImplementedError, None, ""),
        (LookupError, None, ""),
        (AssertionError, None, ""),
    ],
)
async def test_an_answer_that_the_library_cannot_read_is_a_transport_error(
    raised: type[Exception], reason: str | None, text: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Before version 14.2, `websockets` does not wrap these errors, which quote the answer."""

    async def handshake(*_: object) -> None:
        raise raised(KEY)

    monkeypatch.setattr(ClientConnection, "handshake", handshake)
    async with _answering("") as port:
        error = await _failure(_own(port))
    assert (str(error), error.reason) == (f"Unable to reach ERPC WebSocket{text}", reason)


async def test_a_wrong_upgrade_has_no_known_reason() -> None:
    upgrade = f"HTTP/1.1 101 {KEY}\r\nupgrade: websocket\r\nconnection: upgrade\r\n\r\n"
    async with _answering(upgrade) as port:
        error = await _failure(_own(port))
    assert (str(error), error.reason) == ("Unable to reach ERPC WebSocket", None)


async def test_the_addresses_of_a_host_name_give_the_reason(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with _answering("") as port:
        pass  # Nothing listens on this port any more.
    addresses = [
        (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("::1", port, 0, 0)),
        (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port)),
    ]
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_, **__: addresses)
    assert (await _failure(_own(port, host="node.example.test"))).reason == "refused"

    def unknown(*_: object, **__: object) -> None:
        raise socket.gaierror(socket.EAI_NONAME, KEY)

    monkeypatch.setattr(socket, "getaddrinfo", unknown)
    error = await _failure(_own(port, host="node.example.test"))
    assert error.reason == "dns"
    assert str(error) == "Unable to reach ERPC WebSocket: the host name was not found"


async def test_a_host_name_with_a_mistake_is_not_found() -> None:
    assert (await _failure(_own(80, host="node..example.test"))).reason == "dns"


@pytest.mark.parametrize("too_late", [False, True])
async def test_closing_ends_the_calls_that_wait_for_a_connection(too_late: bool) -> None:
    async with _silent(60) as (transport, connecting, gone):
        calls = [asyncio.create_task(transport.request("slotSubscribe")) for _ in range(20)]
        await connecting.wait()
        if too_late:  # The time limit of the call that connects has just passed.
            assert transport._connecting is not None
            transport._connecting.reschedule(0)
            await asyncio.sleep(0)
        await transport.close()
        # `exception` raises when a call has not ended by now.
        assert {str(call.exception()) for call in calls} == {"WebSocket transport is closed"}
        await gone.wait()
        with pytest.raises(ErpcTransportError, match="^WebSocket transport is closed$"):
            await transport.request("slotSubscribe")


@pytest.mark.parametrize("gives_up", [False, True])
async def test_closing_closes_a_connection_that_opens_at_that_moment(
    monkeypatch: pytest.MonkeyPatch, gives_up: bool
) -> None:
    connections: list[ServerConnection] = []
    closing: list[asyncio.Task[None]] = []
    handshake = ClientConnection.handshake

    async def node(connection: ServerConnection) -> None:
        connections.append(connection)
        await connection.wait_closed()

    async def handshake_and_close(*arguments: Any) -> None:
        await handshake(*arguments)
        closing.append(asyncio.create_task(transport.close()))
        await asyncio.sleep(0)  # `close` begins before the call has its connection.
        if gives_up:
            closing[0].cancel()

    monkeypatch.setattr(ClientConnection, "handshake", handshake_and_close)
    async with asyncio.timeout(10), serve(node, "127.0.0.1", 0) as server:
        port = next(iter(server.sockets)).getsockname()[1]
        transport = WebSocketJsonRpcTransport(f"ws://127.0.0.1:{port}/", "", 5, direct=True)
        with pytest.raises(ErpcTransportError, match="^WebSocket transport is closed$"):
            await transport.request("slotSubscribe")
        await asyncio.wait(closing)
        assert closing[0].cancelled() == gives_up
        await connections[0].wait_closed()
        assert transport._connection is transport._reader_task is None


@pytest.mark.parametrize("eager", [False, True])
async def test_a_call_fails_when_its_connection_is_lost_at_once(
    monkeypatch: pytest.MonkeyPatch, eager: bool
) -> None:
    if eager:  # The client starts to read, and notices the loss, before the call goes on.
        if sys.version_info < (3, 12):
            pytest.skip("This Python has no eager tasks.")
        asyncio.get_running_loop().set_task_factory(asyncio.eager_task_factory)
    handshake = ClientConnection.handshake

    async def node(connection: ServerConnection) -> None:
        await connection.close()

    async def handshake_and_loss(connection: ClientConnection, *arguments: Any) -> None:
        await handshake(connection, *arguments)
        await connection.wait_closed()

    monkeypatch.setattr(ClientConnection, "handshake", handshake_and_loss)
    async with asyncio.timeout(10), serve(node, "127.0.0.1", 0) as server:
        port = next(iter(server.sockets)).getsockname()[1]
        transport = WebSocketJsonRpcTransport(f"ws://127.0.0.1:{port}/", "", 5, direct=True)
        with pytest.raises(ErpcTransportError, match="^Unable to reach ERPC WebSocket$"):
            await transport.request("slotSubscribe")


@pytest.mark.parametrize(
    ("frame", "text", "code"),
    [
        (
            (1008, f"Tokens used up:\n add some at https://erpc.example/?key={KEY}"),
            " with code 1008: Tokens used up: add some at https://erpc.example/?key=[REDACTED]",
            1008,
        ),
        ((1013, ""), " with code 1013", 1013),
        ((), "", None),
        (None, "", None),
    ],
)
async def test_the_error_says_why_the_server_has_closed_the_connection(
    frame: tuple[Any, ...] | None, text: str, code: int | None
) -> None:
    async def node(connection: ServerConnection) -> None:
        async for message in connection:
            request = json.loads(message)
            if request["method"] == "slotSubscribe":
                answer = {"jsonrpc": "2.0", "id": request["id"], "result": 7}
                await connection.send(json.dumps(answer))
            elif frame is None:
                connection.transport.abort()
            elif frame:
                await connection.close(*frame)
            else:  # A frame without a code.
                connection.protocol.send_close()
                connection.transport.write(b"".join(connection.protocol.data_to_send()))

    async with asyncio.timeout(10), serve(node, "127.0.0.1", 0) as server:
        port = next(iter(server.sockets)).getsockname()[1]
        async with ErpcClient(_hosted(port)) as client:
            subscriptions = client.solana.subscriptions
            subscription = await subscriptions.slot_subscribe()
            with pytest.raises(ErpcTransportError) as call:
                await subscriptions.raw("close")
            for _ in range(2):
                with pytest.raises(ErpcTransportError) as end:
                    await anext(subscription)
                assert (str(end.value), end.value.close_code) == (str(call.value), code)
    assert str(call.value) == f"ERPC WebSocket connection closed{text}"
    assert (call.value.close_code, call.value.reason) == (code, None)


async def test_a_large_message_does_not_end_the_connection() -> None:
    """The library takes at most 1 MiB, if nobody tells it otherwise."""
    large = "a" * (1 << 20)

    async def handle(connection: ServerConnection) -> None:
        async for raw in connection:
            await connection.send(json.dumps({"id": json.loads(raw)["id"], "result": large}))

    async with serve(handle, "127.0.0.1", 0) as server:
        port = next(iter(server.sockets)).getsockname()[1]
        transport = WebSocketJsonRpcTransport(f"ws://127.0.0.1:{port}/", "", 10, direct=True)
        assert await transport.request("aLargeAnswer") == large
        await transport.close()


async def test_the_answer_to_close_does_not_say_why_the_connection_has_ended() -> None:
    """The server answers with the code of the client."""
    received = asyncio.Event()

    async def node(connection: ServerConnection) -> None:
        async for _ in connection:
            received.set()

    async with asyncio.timeout(10), serve(node, "127.0.0.1", 0) as server:
        client = ErpcClient(_hosted(next(iter(server.sockets)).getsockname()[1]))
        call = asyncio.create_task(client.solana.subscriptions.raw("getSlot"))
        await received.wait()
        await client.close()
        error = call.exception()
    assert isinstance(error, ErpcTransportError)
    assert (str(error), error.close_code) == ("ERPC WebSocket connection closed", None)


async def test_the_time_limit_includes_the_wait_for_another_call_that_connects() -> None:
    async with _silent(0.1) as (transport, *_):
        calls = (transport.request("slotSubscribe") for _ in range(100))
        ends = await asyncio.gather(*calls, return_exceptions=True)
        assert {type(end) for end in ends} == {ErpcTimeoutError}


async def test_a_request_that_gets_no_answer_puts_nothing_in_the_log(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def node(connection: ServerConnection) -> None:
        await connection.wait_closed()

    async with asyncio.timeout(10), serve(node, "127.0.0.1", 0) as server:
        port = next(iter(server.sockets)).getsockname()[1]
        transport = WebSocketJsonRpcTransport(f"ws://127.0.0.1:{port}/", "", 5, direct=True)
        connection = await transport._ensure_connection()
        transport._timeout = 0.01
        with pytest.raises(ErpcTimeoutError):
            await transport.request("slotSubscribe")
        transport._timeout = 5
        # The connection ends while the client sends this one.
        ends = await asyncio.gather(
            transport.request("slotSubscribe"), connection.close(), return_exceptions=True
        )
        assert [str(end) for end in ends] == ["Unable to reach ERPC WebSocket", "None"]
        await transport.close()
    del ends
    gc.collect()  # asyncio logs an error that nobody looked at when it goes away.
    assert caplog.records == []
