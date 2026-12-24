"""Some nodes write `"error": null` beside a result. It says that there was no error."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from websockets.asyncio.server import ServerConnection, serve

from erpc_sdk import ErpcClient, ErpcClientConfig, ErpcInvalidResponseError
from erpc_sdk.subscriptions import WebSocketJsonRpcTransport


@pytest.mark.parametrize("chain", ["solana", "ethereum", "avalanche", "base", "bitcoin", "near"])
async def test_a_null_error_beside_a_result_is_no_error(chain: str) -> None:
    result: dict[str, Any] = {"result": 7}

    def answer(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls = body if isinstance(body, list) else [body]
        answers = [{"jsonrpc": "2.0", "id": call["id"], "error": None, **result} for call in calls]
        return httpx.Response(200, json=answers if isinstance(body, list) else answers[0])

    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http:
        rpc = getattr(ErpcClient(ErpcClientConfig("key"), http_client=http), chain).rpc
        assert await rpc.raw("a_method").send() == 7
        assert await rpc.batch([{"method": "a_method"}]).send() == [7]
        result.clear()
        with pytest.raises(ErpcInvalidResponseError):
            await rpc.raw("a_method").send()


async def test_a_null_error_beside_a_result_is_no_error_on_a_websocket() -> None:
    async def handle(connection: ServerConnection) -> None:
        async for raw in connection:
            answer = {"jsonrpc": "2.0", "id": json.loads(raw)["id"], "result": 7, "error": None}
            await connection.send(json.dumps(answer))

    async with serve(handle, "127.0.0.1", 0) as server:
        port = next(iter(server.sockets)).getsockname()[1]
        transport = WebSocketJsonRpcTransport(f"ws://127.0.0.1:{port}/", "", 10, direct=True)
        assert await transport.request("slotSubscribe") == 7
        await transport.close()
