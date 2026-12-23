"""What an error says about a failed request."""

from __future__ import annotations

import asyncio
import json
import socket
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import httpx
import pytest

from erpc_sdk import (
    ErpcClient,
    ErpcClientConfig,
    ErpcHttpError,
    ErpcJsonRpcError,
    ErpcTransportError,
    RpcEndpointConfig,
)

KEY = "erpc-test-credential"
Call = Callable[[ErpcClient], Awaitable[Any]]
CALLS: dict[str, Call] = {
    "solana": lambda client: client.solana.rpc.get_slot().send(),
    "evm": lambda client: client.ethereum.rpc.eth_block_number().send(),
    "base": lambda client: client.base.rpc.eth_block_number().send(),
    "bitcoin": lambda client: client.bitcoin.rpc.get_block_count().send(),
    "near": lambda client: client.near.rpc.status().send(),
    "tron": lambda client: client.tron.wallet.get_now_block().send(),
    "sui": lambda client: client.sui.grpc.get_service_info().send(),
    "rest": lambda client: client.usage.get_monthly_api_key_usage(),
}


async def _failure(call: Call, answer: Callable[[httpx.Request], httpx.Response]) -> Any:
    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http:
        client = ErpcClient(ErpcClientConfig(KEY), http_client=http)
        with pytest.raises((ErpcHttpError, ErpcTransportError)) as caught:
            await call(client)
        await client.close()
    assert caught.value.__context__ is None and caught.value.__cause__ is None
    return caught.value


@pytest.mark.parametrize("name", CALLS)
async def test_an_http_refusal_gives_its_reason_and_the_time_to_wait(name: str) -> None:
    error = await _failure(
        CALLS[name],
        lambda _: httpx.Response(
            429,
            headers={"retry-after": "3"},
            json={"message": f"\u26a0\ufe0f Unauthorized API KEY {KEY}"},
        ),
    )
    assert (error.status, error.retry_after) == (429, 3.0)
    assert error.reason == "Unauthorized API KEY [REDACTED]"
    assert str(error) == "ERPC request failed with HTTP 429: Unauthorized API KEY [REDACTED]"


@pytest.mark.parametrize(
    ("body", "reason"),
    [
        ('{"error":"Unauthorized"}', "Unauthorized"),
        ('{"error":{"code":-32000,"message":"Upstream\\nfailed"}}', "Upstream failed"),
        (json.dumps({"message": "x" * 400}), "x" * 300),
        ("<html>Bad gateway</html>", None),
        ('{"error":{"code":1}}', None),
        (json.dumps({"message": "late", "padding": "x" * 70_000}), None),
        ("null", None),
        ("[" * 60_000, None),
    ],
)
async def test_the_reason_is_read_from_the_forms_the_endpoints_use(
    body: str, reason: str | None
) -> None:
    error = await _failure(CALLS["solana"], lambda _: httpx.Response(502, text=body))
    assert (error.status, error.reason, error.retry_after) == (502, reason, None)


class _Endless(httpx.AsyncByteStream):
    async def __aiter__(self) -> AsyncIterator[bytes]:
        await asyncio.sleep(3600)
        yield b""


async def test_the_text_of_a_refusal_that_never_ends_is_not_awaited() -> None:
    error = await _failure(CALLS["bitcoin"], lambda _: httpx.Response(503, stream=_Endless()))
    assert str(error) == "ERPC request failed with HTTP 503"


@pytest.mark.parametrize("name", ["bitcoin", "sui"])
async def test_a_refusal_keeps_its_status_when_the_time_ends_with_its_text(name: str) -> None:
    transport = httpx.MockTransport(lambda _: httpx.Response(503, stream=_Endless()))
    async with httpx.AsyncClient(transport=transport) as http:
        client = ErpcClient(ErpcClientConfig(KEY, timeout=0.2), http_client=http)
        with pytest.raises(ErpcHttpError, match="HTTP 503"):
            await CALLS[name](client)


@pytest.mark.parametrize("name", CALLS)
async def test_a_connection_that_is_cut_inside_an_answer_is_closed(name: str) -> None:
    class Cut(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            yield b"{"
            raise httpx.RemoteProtocolError(
                "peer closed connection without sending complete message body"
            )

    content_type = "application/grpc-web+proto" if name == "sui" else "application/json"
    error = await _failure(
        CALLS[name],
        lambda _: httpx.Response(200, headers={"content-type": content_type}, stream=Cut()),
    )
    assert error.reason == "closed"


@pytest.mark.parametrize("name", ["solana", "base", "bitcoin", "near"])
async def test_the_data_of_an_rpc_error_is_cleaned_down_to_a_fixed_depth(name: str) -> None:
    deep: object = KEY
    for _ in range(40):
        deep = [deep]
    data = {"note": f"key {KEY}", KEY: [7, 10**30, True, None, {"at": "x"}], "deep": deep}

    def refuse(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        error = {"code": -32000, "message": f"bad key {KEY}", "data": data}
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "error": error})

    async with httpx.AsyncClient(transport=httpx.MockTransport(refuse)) as http:
        client = ErpcClient(ErpcClientConfig(KEY), http_client=http)
        with pytest.raises(ErpcJsonRpcError) as caught:
            await CALLS[name](client)
    cleaned: Any = caught.value.data
    assert str(caught.value) == "bad key [REDACTED]"
    depth = 0
    deep = cleaned.pop("deep")
    while isinstance(deep, list):
        deep = deep[0]
        depth += 1
    assert (depth, deep) == (31, "[REDACTED]")
    assert cleaned == {
        "note": "key [REDACTED]",
        "[REDACTED]": [7, 10**30, True, None, {"at": "x"}],
    }
    assert {type(value) for value in cleaned["[REDACTED]"]} == {int, bool, type(None), dict}


def test_the_reason_is_never_that_of_an_error_the_caller_is_handling() -> None:
    def cut(_: httpx.Request) -> httpx.Response:
        raise httpx.ReadError("cut")

    async def call(name: str) -> str | None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(cut)) as http:
            client = ErpcClient(ErpcClientConfig(KEY), http_client=http)
            with pytest.raises(ErpcTransportError) as caught:
                await CALLS[name](client)
        return caught.value.reason

    try:
        raise ConnectionRefusedError
    except ConnectionRefusedError:
        reasons = {name: asyncio.run(call(name)) for name in CALLS}
    assert reasons == dict.fromkeys(CALLS)


async def test_a_failed_connection_is_named_without_the_text_of_its_cause() -> None:
    def lookup(_: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(KEY) from socket.gaierror(-2, KEY)

    error = await _failure(CALLS["solana"], lookup)
    assert error.reason == "dns"
    assert str(error) == "Unable to reach ERPC: the host name was not found"

    async def close(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if (await reader.read(1)) != b"P":  # not the POST of a plain request
            writer.write(b"HTTP/1.1 400 Bad Request\r\n\r\n")
        writer.close()

    async def reason(scheme: str) -> str | None:
        endpoint = RpcEndpointConfig(f"{scheme}://127.0.0.1:{port}/")
        async with ErpcClient(ErpcClientConfig(ethereum_rpc=endpoint)) as client:
            with pytest.raises(ErpcTransportError) as caught:
                await client.ethereum.rpc.eth_block_number().send()
        return caught.value.reason

    server = await asyncio.start_server(close, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    assert await reason("http") == "closed"
    assert await reason("https") == "tls"
    server.close()
    assert await reason("http") == "refused"
