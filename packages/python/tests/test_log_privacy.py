"""No credential reaches the log records of the HTTP and WebSocket libraries."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

import httpx
import pytest
from websockets.asyncio.client import connect
from websockets.asyncio.server import ServerConnection, serve

from erpc_sdk import (
    BridgeError,
    ErpcClient,
    ErpcClientConfig,
    ErpcCloudClient,
    ErpcCloudClientConfig,
    ErpcHttpError,
    MayanSwiftV2BridgeClient,
    RpcEndpointConfig,
    SuiGrpcWebEndpointConfig,
)
from erpc_sdk.bridge_local import LocalRuntime
from erpc_sdk.bridge_local._evidence_rpc import _rpc_call
from erpc_sdk.bridge_local._source_swap import _fetch_source_swap
from erpc_sdk.types import DEFAULT_REQUEST_OPTIONS


@asynccontextmanager
async def _failing_server() -> AsyncIterator[str]:
    async def answer(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        with_body = await reader.readuntil(b"\r\n\r\n")
        for line in with_body.split(b"\r\n"):
            if line.lower().startswith(b"content-length:"):
                await reader.readexactly(int(line.split(b":")[1]))
        writer.write(
            b"HTTP/1.1 500 no path-secret\r\nx-echo: /path-secret?api-key=key-secret\r\n"
            b"content-length: 0\r\nconnection: close\r\n\r\n"
        )
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(answer, "127.0.0.1", 0)
    async with server:
        yield f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}"


async def test_http_records_of_sdk_requests_show_the_origin_only(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    async with _failing_server() as origin, httpx.AsyncClient(timeout=None) as http:
        node = RpcEndpointConfig(
            f"{origin}/path-secret?token=query-secret", headers={"x-node": "header-secret"}
        )
        config = ErpcClientConfig(
            "key-secret",
            endpoint=f"{origin}/path-secret",
            account_endpoint=f"{origin}/path-secret",
            ethereum_rpc=node,
            base_rpc=node,
            sui_grpc_web=SuiGrpcWebEndpointConfig(f"{origin}/path-secret?token=query-secret"),
        )
        client = ErpcClient(config, http_client=http)
        cloud = ErpcCloudClient(ErpcCloudClientConfig("key-secret", endpoint=origin))
        bridge = MayanSwiftV2BridgeClient(
            {"builder_endpoint": f"{origin}/path-secret", "builder_api_key": "key-secret"},
            http_client=http,
        )
        runtime = LocalRuntime(None, http, 5, 60)
        options = DEFAULT_REQUEST_OPTIONS
        calls: list[Callable[[], Awaitable[object]]] = [
            client.solana.rpc.get_health().send,
            client.ethereum.rpc.eth_chain_id().send,
            client.base.rpc.eth_chain_id().send,
            client.bitcoin.rpc.get_block_count().send,
            client.sui.grpc.get_service_info().send,
            client.account.get_token_balance,
            cloud.catalog.list,
            lambda: bridge._provider_request(
                method="GET",
                endpoint=f"{origin}/path-secret",
                body=None,
                include_builder_key=True,
                operation="quote",
                options=options,
            ),
            lambda: _fetch_source_swap(runtime, f"{origin}/path-secret", options),
            lambda: _rpc_call(runtime, node, "eth_chainId", [], options),
        ]

        async def expect_failure(call: Callable[[], Awaitable[object]]) -> None:
            with pytest.raises((ErpcHttpError, BridgeError)):
                await call()

        # The caller's own request runs at the same time and stays as it is.
        await asyncio.gather(
            http.get(f"{origin}/mine?note=visible"), *(expect_failure(call) for call in calls)
        )
        await client.close()
        await cloud.close()

    messages = [record.getMessage() for record in caplog.records]
    requests = [
        record.getMessage()
        for record in caplog.records
        if record.getMessage().startswith("HTTP Request: ") and "/mine" not in record.getMessage()
    ]
    assert len(requests) == len(calls)
    assert all(f'{origin}/ "HTTP/1.1 500' in message for message in requests)
    assert any("/mine?note=visible" in message for message in messages)
    # Only the answer to the caller's own request may show its status line and headers.
    headers, status = sorted(message for message in messages if "-secret" in message)
    assert "/mine?note=visible" in headers
    assert "receive_response_headers.complete" in status


async def test_websocket_records_keep_the_handshake_and_messages_out(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)

    async def node(connection: ServerConnection) -> None:
        async for text in connection:
            request = json.loads(text)
            await connection.send(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": 1}))

    server_log = logging.getLogger("test.websocket.server")
    server_log.propagate = False
    async with serve(node, "127.0.0.1", 0, logger=server_log) as server:
        origin = f"ws://127.0.0.1:{next(iter(server.sockets)).getsockname()[1]}"
        rpc = RpcEndpointConfig(
            "https://node.example", websocket_url=f"{origin}/path-secret?token=query-secret"
        )
        async with ErpcClient(ErpcClientConfig(ethereum_rpc=rpc)) as client:
            await client.ethereum.subscriptions.raw("eth_call", ["param-secret"])
        assert [r.getMessage() for r in caplog.records if "-secret" in r.getMessage()] == []
        async with connect(f"{origin}/mine"):
            pass
    assert "> GET /mine HTTP/1.1" in [record.getMessage() for record in caplog.records]
