"""What an error says about a failed request."""

from __future__ import annotations

import asyncio
import json
import socket
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import fields
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest

from erpc_sdk import (
    ErpcClient,
    ErpcClientConfig,
    ErpcConfigError,
    ErpcHttpError,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    ErpcTransportError,
    HttpJsonRpcTransport,
    NearBlockReference,
    RpcEndpointConfig,
    SuiGrpcWebEndpointConfig,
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


_URL = "https://node.example.test/"
OWN_NODES = {
    "solana": ErpcClientConfig(solana_rpc=RpcEndpointConfig(_URL)),
    "evm": ErpcClientConfig(ethereum_rpc=RpcEndpointConfig(_URL)),
    "base": ErpcClientConfig(base_rpc=RpcEndpointConfig(_URL)),
    "bitcoin": ErpcClientConfig(bitcoin_rpc=RpcEndpointConfig(_URL)),
    "near": ErpcClientConfig(near_rpc=RpcEndpointConfig(_URL)),
    "tron": ErpcClientConfig(tron_http=RpcEndpointConfig(_URL)),
    "sui": ErpcClientConfig(sui_grpc_web=SuiGrpcWebEndpointConfig(_URL)),
}


async def _failure(
    call: Call,
    answer: Callable[[httpx.Request], httpx.Response],
    config: ErpcClientConfig | None = None,
) -> Any:
    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http:
        client = ErpcClient(config or ErpcClientConfig(KEY), http_client=http)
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
            json={"message": f"\u26a0\ufe0f Unauthorized API KEY {KEY} of own-secret"},
        ),
        ErpcClientConfig(KEY, headers={"x-note": "own-secret"}),
    )
    assert (error.status, error.retry_after) == (429, 3.0)
    assert error.reason == "Unauthorized API KEY [REDACTED] of [REDACTED]"
    assert str(error) == f"ERPC request failed with HTTP 429: {error.reason}"


async def test_a_request_that_cannot_be_built_does_not_show_its_values() -> None:
    endless: list[Any] = ["password"]
    endless.append(endless)
    for headers, value, message in (
        ({}, {"password"}, "Unable to construct direct HTTP request"),
        ({}, endless, "Unable to construct direct HTTP request"),
        ({"x": "pass\u00f8rd"}, 1, "direct endpoint headers must contain valid HTTP values"),
    ):
        async with httpx.AsyncClient() as http:
            transport = HttpJsonRpcTransport(
                api_key=None, endpoint=_URL, headers=headers, timeout=30, client=http, direct=True
            )
            with pytest.raises((ErpcConfigError, ErpcTransportError)) as caught:
                await transport.request("getSlot", [value])
        assert str(caught.value) == message
        assert caught.value.__cause__ is None
        assert caught.value.__context__ is None or caught.value.__suppress_context__


@pytest.mark.parametrize("name", CALLS)
async def test_http_401_says_to_check_the_rpc_key_where_one_was_sent(name: str) -> None:
    refusal = httpx.Response(401, json={"error": "Unauthorized."})
    hosted = await _failure(CALLS[name], lambda _: refusal)
    expected = "ERPC request failed with HTTP 401: Unauthorized."
    advice = "ERPC request failed with HTTP 401: Unauthorized; check the RPC key"
    # The REST API has another key.
    assert str(hosted) == (expected if name == "rest" else advice)
    assert hosted.reason == "Unauthorized."
    if name in OWN_NODES:
        assert str(await _failure(CALLS[name], lambda _: refusal, OWN_NODES[name])) == expected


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
async def test_a_redirect_that_cannot_be_read_does_not_say_that_nothing_was_sent(name: str) -> None:
    redirect = httpx.Response(302, headers={"location": "https://xn--a/"})
    assert (await _failure(CALLS[name], lambda _: redirect)).reason is None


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


@pytest.mark.parametrize("name", CALLS)
async def test_a_call_says_that_the_program_has_closed_its_client(name: str) -> None:
    call, sent = CALLS[name], asyncio.Event()

    async def silent(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        await reader.readuntil(b"\r\n\r\n")
        sent.set()
        await reader.read()
        writer.close()

    async with asyncio.timeout(10), await asyncio.start_server(silent, "127.0.0.1", 0) as server:
        url = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}/"
        names = (field.name for field in fields(ErpcClientConfig))
        config = ErpcClientConfig(KEY, **{key: url for key in names if key.endswith("endpoint")})
        client = ErpcClient(config)
        waiting = asyncio.ensure_future(call(client))
        await sent.wait()
        await client.close()
        http = httpx.AsyncClient()
        own = ErpcClient(config, http_client=http)
        at_that_moment = asyncio.gather(call(own), http.aclose())
        for ended in (waiting, call(client), at_that_moment):
            with pytest.raises(ErpcTransportError, match="^HTTP client is closed$") as caught:
                await ended
            assert caught.value.__context__ is None and caught.value.__cause__ is None


@pytest.mark.parametrize("name", CALLS)
async def test_an_answer_that_arrived_is_not_hidden_when_the_client_closes(name: str) -> None:
    class Closing(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            yield b"{}"

        async def aclose(self) -> None:
            await http.aclose()

    refusal = httpx.Response(503, stream=Closing())
    http = httpx.AsyncClient(transport=httpx.MockTransport(lambda _: refusal))
    with pytest.raises(ErpcHttpError, match="HTTP 503"):
        await CALLS[name](ErpcClient(ErpcClientConfig(KEY), http_client=http))
    assert http.is_closed


@pytest.mark.parametrize("name", CALLS)
async def test_a_mock_of_an_http_client_does_not_count_as_closed(name: str) -> None:
    http = AsyncMock(spec=httpx.AsyncClient, headers=httpx.Headers())
    http.send.side_effect = httpx.ConnectError("no network in this test")
    with pytest.raises(ErpcTransportError, match="^Unable to reach "):
        await CALLS[name](ErpcClient(ErpcClientConfig(KEY), http_client=http))
    assert http.send.await_count == 1


NEAR_ACCOUNT = '"amount":"1","locked":"0","code_hash":"c","block_hash":"b","block_height":1'


@pytest.mark.parametrize("levels", [600, 3_000, 200_000])
@pytest.mark.parametrize(
    "call",
    [
        lambda client: client.solana.rpc.raw("getSlot").send(),
        lambda client: client.base.rpc.raw("eth_blockNumber").send(),
        lambda client: client.bitcoin.rpc.raw("getblockcount").send(),
        lambda client: client.near.rpc.raw("status").send(),
        lambda client: client.near.rpc.batch([{"method": "status"}]).send(),
        lambda client: client.near.rpc.view_account("a", NearBlockReference.final()).send(),
        lambda client: client.tron.wallet.get_now_block().send(),
        lambda client: client.account.get_token_balance(),
    ],
    ids=["solana", "base", "bitcoin", "near", "near batch", "near account", "tron", "rest"],
)
async def test_an_answer_of_any_depth_is_a_value_or_an_invalid_response(
    call: Call, levels: int
) -> None:
    nested = "[" * levels + "]" * levels
    result = f'{{{NEAR_ACCOUNT},"storage_usage":1,"more":{nested}}}'

    def answer(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content or b"{}")
        text = f'{{"jsonrpc":"2.0","id":1,"result":{result}}}'
        return httpx.Response(200, text=f"[{text}]" if isinstance(body, list) else text)

    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http:
        client = ErpcClient(ErpcClientConfig(KEY), http_client=http)
        try:
            await call(client)
        except ErpcInvalidResponseError as error:
            assert error.__cause__ is None and error.__context__ is None
        else:
            assert levels < 200_000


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
