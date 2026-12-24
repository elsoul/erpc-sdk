"""The user name and the password in a hosted URL are sent to its endpoint, and never shown."""

from __future__ import annotations

import base64
import json
from dataclasses import fields, is_dataclass
from typing import Any

import httpx
import pytest
from websockets.asyncio.server import ServerConnection, serve

from erpc_sdk import (
    ErpcClient,
    ErpcClientConfig,
    ErpcHttpError,
    ErpcJsonRpcError,
    RpcEndpointConfig,
)
from erpc_sdk.config import hosted_redactions
from erpc_sdk.subscriptions import WebSocketJsonRpcTransport
from erpc_sdk.transport import RestTransport
from erpc_sdk.tron_transport import TronHttpTransport

KEY = "erpc-test-credential"
NAME, PASSWORD = "team@7", "p@ss/word-1"
WRITTEN = "te%61m%407:p%40ss%2Fword%2D1"
URL = f"https://{WRITTEN}@node.example.test/base"
SENT = base64.b64encode(f"{NAME}:{PASSWORD}".encode()).decode()
CONFIGS = {
    "avalanche": ErpcClientConfig(KEY, avalanche_endpoint=URL),
    # Bitcoin refuses such a URL, unless it has an endpoint of its own.
    "solana": ErpcClientConfig(
        KEY, endpoint=URL, bitcoin_rpc=RpcEndpointConfig("https://bitcoin.example.test/")
    ),
}


def _shown(part: Any) -> list[str]:
    """Every ``endpoint`` that a program can read from one part of a client."""
    if is_dataclass(part):
        return [url for field in fields(part) for url in _shown(getattr(part, field.name))]
    return [part.endpoint] if hasattr(part, "endpoint") else []


@pytest.mark.parametrize("chain", CONFIGS)
async def test_a_client_sends_the_password_of_a_url_and_does_not_show_it(chain: str) -> None:
    sent: list[str] = []

    def refuse(request: httpx.Request) -> httpx.Response:
        sent.append(request.headers["authorization"])
        text = f"{NAME} may not call {URL} with {PASSWORD} or {SENT}"
        return httpx.Response(403, json={"message": text})

    async with httpx.AsyncClient(transport=httpx.MockTransport(refuse)) as http:
        async with ErpcClient(CONFIGS[chain], http_client=http) as client:
            part = getattr(client, chain)
            shown = _shown(part)
            with pytest.raises(ErpcHttpError) as caught:
                await part.rpc.raw("a_method").send()
    assert sent == [f"Basic {SENT}"]
    assert shown and all(url.startswith("https://node.example.test/base") for url in shown)
    assert caught.value.reason == (
        "[REDACTED] may not call https://[REDACTED]:[REDACTED]@node.example.test/base "
        "with [REDACTED] or [REDACTED]"
    )


async def test_an_error_on_a_websocket_does_not_show_the_password_of_the_url() -> None:
    """The WebSocket client sends the user name and the password as the URL writes them."""

    async def refuse(connection: ServerConnection) -> None:
        assert connection.request is not None
        sent = connection.request.headers["authorization"]
        written = base64.b64decode(sent.removeprefix("Basic ")).decode()
        assert written == WRITTEN
        name, password = written.split(":")
        text = f"{name} may not subscribe with {password} or {sent}"
        request = json.loads(await connection.recv())
        error = {"code": -32000, "message": text}
        await connection.send(json.dumps({"id": request["id"], "error": error}))

    async with serve(refuse, "127.0.0.1", 0) as server:
        port = server.sockets[0].getsockname()[1]
        transport = WebSocketJsonRpcTransport(f"ws://{WRITTEN}@127.0.0.1:{port}/", KEY, 5)
        with pytest.raises(ErpcJsonRpcError) as caught:
            await transport.request("a_method")
        await transport.close()
    assert str(caught.value) == "[REDACTED] may not subscribe with [REDACTED] or Basic [REDACTED]"


def test_a_url_without_a_password_has_nothing_to_hide() -> None:
    assert hosted_redactions(KEY, {}, "https://node.example.test/base") == (KEY,)


async def test_no_transport_shows_the_password_of_its_url() -> None:
    async with httpx.AsyncClient() as http:
        rest = RestTransport(credential=KEY, endpoint=URL, headers={}, timeout=1, client=http)
        assert rest.endpoint == "https://node.example.test/base"
    websocket = WebSocketJsonRpcTransport(URL.replace("https", "wss"), KEY, 1)
    assert websocket.endpoint == "wss://node.example.test/base"
    assert TronHttpTransport(endpoint=URL, api_key=KEY).endpoint == "https://node.example.test/"
