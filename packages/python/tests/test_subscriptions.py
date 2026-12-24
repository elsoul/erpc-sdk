from __future__ import annotations

import asyncio
import json
from collections.abc import Callable

import pytest
from websockets.asyncio.server import ServerConnection, serve

import erpc_sdk._websocket_connection as websocket_module
from erpc_sdk import (
    ErpcClient,
    ErpcClientConfig,
    ErpcJsonRpcError,
    ErpcNotConfiguredError,
    ErpcTransportError,
    EthereumSubscriptions,
    RpcEndpointConfig,
    RpcSubscription,
    SolanaSubscriptions,
)
from erpc_sdk.subscriptions import WebSocketJsonRpcTransport
from erpc_sdk.types import DEFAULT_REQUEST_OPTIONS, JsonRpcParams, JsonValue, RequestOptions


class FakeWebSocketTransport:
    def __init__(self, subscription_id: JsonValue) -> None:
        self.subscription_id = subscription_id
        self.calls: list[tuple[str, JsonRpcParams | None]] = []
        self.listeners: set[Callable[[dict[str, JsonValue]], object]] = set()
        self.closed = False

    async def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        self.calls.append((method, params))
        if method.endswith("Unsubscribe") or method == "eth_unsubscribe":
            return True
        return self.subscription_id

    def on_notification(
        self, listener: Callable[[dict[str, JsonValue]], object]
    ) -> Callable[[], None]:
        self.listeners.add(listener)

        def remove() -> None:
            self.listeners.discard(listener)

        return remove

    async def close(self) -> None:
        self.closed = True

    def notify(self, subscription_id: JsonValue, result: JsonValue) -> None:
        notification: dict[str, JsonValue] = {
            "jsonrpc": "2.0",
            "method": "notification",
            "params": {"subscription": subscription_id, "result": result},
        }
        for listener in tuple(self.listeners):
            listener(notification)


@pytest.mark.asyncio
async def test_solana_subscription_routes_notifications_and_unsubscribes_once() -> None:
    transport = FakeWebSocketTransport(7)
    subscriptions = SolanaSubscriptions(transport)  # type: ignore[arg-type]
    received: list[JsonValue] = []
    subscription = await subscriptions.account_subscribe(
        "address", {"commitment": "processed"}, listener=received.append
    )
    transport.notify(8, "wrong")
    transport.notify(7, {"slot": 12})
    assert await anext(subscription) == {"slot": 12}
    assert received == [{"slot": 12}]
    assert await subscription.unsubscribe() is True
    assert await subscription.unsubscribe() is True
    assert transport.calls == [
        ("accountSubscribe", ["address", {"commitment": "processed"}]),
        ("accountUnsubscribe", [7]),
    ]
    assert transport.listeners == set()


@pytest.mark.asyncio
async def test_notifications_that_arrive_with_the_subscribe_answer_are_delivered() -> None:
    class EagerTransport(FakeWebSocketTransport):
        async def request(
            self,
            method: str,
            params: JsonRpcParams | None = None,
            options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
        ) -> JsonValue:
            for subscription_id, result in ((7, "first"), (8, "other"), (7, "second")):
                self.notify(subscription_id, result)
            return await super().request(method, params, options)

    received: list[JsonValue] = []
    subscriptions = SolanaSubscriptions(EagerTransport(7))  # type: ignore[arg-type]
    subscription = await subscriptions.account_subscribe("address", listener=received.append)
    async with asyncio.timeout(5):
        assert [await anext(subscription), await anext(subscription)] == ["first", "second"]
    assert received == ["first", "second"]


@pytest.mark.asyncio
async def test_a_lost_connection_ends_its_subscriptions_and_not_the_next_ones() -> None:
    connections: list[ServerConnection] = []

    async def node(connection: ServerConnection) -> None:
        connections.append(connection)
        async for raw in connection:
            answer = {"jsonrpc": "2.0", "id": json.loads(raw)["id"], "result": 1}
            await connection.send(json.dumps(answer))
            params = {"subscription": 1, "result": f"connection {len(connections)}"}
            await connection.send(json.dumps({"jsonrpc": "2.0", "method": "n", "params": params}))

    async with asyncio.timeout(10), serve(node, "127.0.0.1", 0) as server:
        url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}/"
        subscriptions = SolanaSubscriptions(WebSocketJsonRpcTransport(url, "", 5, direct=True))
        received: list[JsonValue] = []
        first = await subscriptions.account_subscribe("a", listener=received.append)
        assert await anext(first) == "connection 1"
        await connections[0].close()
        for _ in range(2):
            with pytest.raises(ErpcTransportError):
                await anext(first)

        second = await subscriptions.account_subscribe("b")
        assert await anext(second) == "connection 2"
        assert received == ["connection 1"]
        assert await first.unsubscribe() is True
        await subscriptions.close()
        assert [item async for item in second] == []


async def test_a_call_that_waits_while_a_connection_is_lost_starts_on_the_next_one() -> None:
    connections: list[ServerConnection] = []

    async def node(connection: ServerConnection) -> None:
        connections.append(connection)
        if len(connections) == 1:
            connection.transport.abort()
            return
        async for raw in connection:
            request = json.loads(raw)["id"]
            await connection.send(json.dumps({"id": request, "result": request}))
            params = {"subscription": request, "result": "news"}
            await connection.send(json.dumps({"method": "n", "params": params}))

    async def start() -> RpcSubscription[int]:
        try:
            return await subscriptions.slot_subscribe()
        except ErpcTransportError:
            return await subscriptions.slot_subscribe()

    async with asyncio.timeout(5), serve(node, "127.0.0.1", 0) as server:
        url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}/"
        subscriptions = SolanaSubscriptions(WebSocketJsonRpcTransport(url, "", 5, direct=True))
        # The first call opens a connection, and the others wait for it.
        started = await asyncio.gather(*(start() for _ in range(6)))
        assert [await anext(subscription) for subscription in started] == ["news"] * 6
        # They end with the connection that they are on.
        await connections[1].close()
        for subscription in started:
            with pytest.raises(ErpcTransportError):
                await anext(subscription)


async def test_calls_that_start_together_share_a_connection() -> None:
    connections: list[ServerConnection] = []

    async def node(connection: ServerConnection) -> None:
        connections.append(connection)
        async for raw in connection:
            answer = {"id": json.loads(raw)["id"], "result": len(connections)}
            await connection.send(json.dumps(answer))

    async with asyncio.timeout(5), serve(node, "127.0.0.1", 0) as server:
        url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}/"
        transport = WebSocketJsonRpcTransport(url, "", 5, direct=True)
        calls = (transport.request("slotSubscribe") for _ in range(3))
        assert await asyncio.gather(*calls) == [1, 1, 1]
        await transport.close()


async def test_one_of_two_equal_subscriptions_ends_alone() -> None:
    # As from a Solana node: both have the same id, and one request would end both.
    transport = FakeWebSocketTransport(7)
    subscriptions = SolanaSubscriptions(transport)  # type: ignore[arg-type]
    first = await subscriptions.account_subscribe("a")
    second = await subscriptions.account_subscribe("a")
    transport.subscription_id = 8
    await subscriptions.account_subscribe("b")
    transport.calls.clear()
    assert await first.unsubscribe() is True
    await asyncio.sleep(0)
    transport.notify(7, "still open")
    async with asyncio.timeout(5):
        assert [value async for value in first] == []
        assert await anext(second) == "still open"
        assert await second.unsubscribe() is True
        assert [value async for value in second] == []
    assert transport.calls == [("accountUnsubscribe", [7])]


@pytest.mark.parametrize("closed_by", ["program", "node"])
async def test_a_connection_ends_while_the_program_unsubscribes(closed_by: str) -> None:
    async def node(connection: ServerConnection) -> None:
        request = json.loads(await connection.recv())
        await connection.send(json.dumps({"id": request["id"], "result": 7}))
        # The end of this function closes the connection.
        await (connection.wait_closed() if closed_by == "program" else connection.recv())

    async with asyncio.timeout(5), serve(node, "127.0.0.1", 0) as server:
        port = next(iter(server.sockets)).getsockname()[1]
        transport = WebSocketJsonRpcTransport(f"ws://127.0.0.1:{port}/", "", 10, direct=True)
        subscription = await SolanaSubscriptions(transport).account_subscribe("a")
        unsubscribing = asyncio.create_task(subscription.unsubscribe())
        if closed_by == "program":
            await asyncio.sleep(0)
            await transport.close()
            assert await unsubscribing is True
        else:
            with pytest.raises(ErpcTransportError):
                await unsubscribing
        assert await subscription.unsubscribe() is True
        assert not transport._subscription_calls


@pytest.mark.asyncio
async def test_a_message_that_is_nested_too_deeply_does_not_end_the_connection() -> None:
    async def handle(connection: ServerConnection) -> None:
        async for raw in connection:
            await connection.send("[" * 200_000 + "]" * 200_000)
            await connection.send(json.dumps({"id": json.loads(raw)["id"], "result": 7}))

    async with serve(handle, "127.0.0.1", 0) as server:
        port = next(iter(server.sockets)).getsockname()[1]
        transport = WebSocketJsonRpcTransport(f"ws://127.0.0.1:{port}/", "", 10, direct=True)
        assert await transport.request("slotSubscribe") == 7
        await transport.close()


async def test_a_subscription_of_your_own_ends_after_unsubscribe() -> None:
    async def unsubscribe() -> bool:
        return True

    subscription = RpcSubscription("own", asyncio.Queue(), unsubscribe)
    await subscription.unsubscribe()
    async with asyncio.timeout(5):
        assert [item async for item in subscription] == []


@pytest.mark.asyncio
async def test_a_transport_subclass_without_the_base_init_subscribes() -> None:
    class OwnTransport(WebSocketJsonRpcTransport):
        def __init__(self) -> None:
            self._listeners = set()

        async def request(
            self,
            method: str,
            params: JsonRpcParams | None = None,
            options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
        ) -> JsonValue:
            del params, options
            return True if method == "eth_unsubscribe" else "own"

    transport = OwnTransport()
    subscription = await EthereumSubscriptions(transport).subscribe("newHeads")
    assert await subscription.unsubscribe() is True
    assert transport._listeners == set()


@pytest.mark.asyncio
async def test_a_cancelled_subscribe_keeps_no_listener() -> None:
    class SilentTransport(FakeWebSocketTransport):
        async def request(
            self,
            method: str,
            params: JsonRpcParams | None = None,
            options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
        ) -> JsonValue:
            await asyncio.sleep(60)
            return None

    transport = SilentTransport(7)
    with pytest.raises(TimeoutError):
        async with asyncio.timeout(0.01):
            await EthereumSubscriptions(transport).subscribe("newHeads")  # type: ignore[arg-type]
    assert transport.listeners == set()


@pytest.mark.asyncio
async def test_ethereum_subscription_uses_string_id() -> None:
    transport = FakeWebSocketTransport("sub-id")
    subscriptions = EthereumSubscriptions(transport)  # type: ignore[arg-type]
    subscription = await subscriptions.subscribe("newHeads", {"include": "full"})
    transport.notify("sub-id", {"number": "0x1"})
    assert await anext(subscription) == {"number": "0x1"}
    assert await subscription.unsubscribe() is True
    assert transport.calls == [
        ("eth_subscribe", ["newHeads", {"include": "full"}]),
        ("eth_unsubscribe", ["sub-id"]),
    ]


@pytest.mark.asyncio
async def test_direct_subscription_without_wss_fails_locally_even_with_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def unexpected_connect(*_: object, **__: object) -> object:
        raise AssertionError("direct subscription attempted an unexpected connection")

    monkeypatch.setattr(websocket_module, "_DirectConnect", unexpected_connect)
    client = ErpcClient(
        ErpcClientConfig(
            "shared-key",
            ethereum_rpc=RpcEndpointConfig("https://customer.example/rpc"),
        )
    )
    with pytest.raises(ErpcNotConfiguredError) as captured:
        await client.ethereum.subscriptions.subscribe("newHeads")
    assert captured.value.namespace == "ethereum.subscriptions"
    await client.close()


class _DirectConnection:
    def __init__(self) -> None:
        self.messages: asyncio.Queue[str | None] = asyncio.Queue()
        self.sent: list[str] = []

    def __aiter__(self) -> _DirectConnection:
        return self

    async def __anext__(self) -> str:
        value = await self.messages.get()
        if value is None:
            raise StopAsyncIteration
        return value

    async def send(self, raw: str) -> None:
        self.sent.append(raw)
        request = json.loads(raw)
        await self.messages.put(
            json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": request["id"],
                    "error": {
                        "code": -32000,
                        "message": "ws%2fx ws/x header-secret",
                        "data": {"ws/x": "ws%2fx", "header-secret": "header-secret"},
                    },
                }
            )
        )

    async def close(self) -> None:
        await self.messages.put(None)


@pytest.mark.asyncio
async def test_direct_subscription_redacts_independent_ws_query_and_header_secrets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    connection = _DirectConnection()
    connected_urls: list[str] = []

    async def fake_connect(url: str, *, open_timeout: float) -> _DirectConnection:
        del open_timeout
        connected_urls.append(url)
        return connection

    monkeypatch.setattr(websocket_module, "_DirectConnect", fake_connect)
    client = ErpcClient(
        ErpcClientConfig(
            ethereum_rpc=RpcEndpointConfig(
                "https://customer.example/rpc?token=http%2Fsecret",
                websocket_url="wss://customer.example/socket?token=ws%2Fx",
                headers={"authorization": "Bearer header-secret"},
            )
        )
    )
    with pytest.raises(ErpcJsonRpcError) as captured:
        await client.ethereum.subscriptions.raw("eth_subscribe", ["newHeads"])
    rendered = f"{captured.value} {captured.value.data!r}"
    for secret in ("ws%2fx", "ws%2Fx", "ws/x", "header-secret"):
        assert secret not in rendered
    assert connected_urls == ["wss://customer.example/socket?token=ws%2Fx"]
    assert "api-key" not in connected_urls[0]
    await client.close()
