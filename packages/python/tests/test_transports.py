"""What every HTTP transport does the same way: cancel, time out, and refuse bad settings."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest

from erpc_sdk import (
    ErpcAbortedError,
    ErpcClient,
    ErpcClientConfig,
    ErpcConfigError,
    ErpcHttpError,
    ErpcInvalidResponseError,
    ErpcTimeoutError,
    ErpcTransportError,
    RequestOptions,
    RpcEndpointConfig,
    SuiGrpcWebEndpointConfig,
)
from erpc_sdk._sui_grpc_web import SuiGrpcWebTransport
from erpc_sdk.base import _EvmHttpTransport
from erpc_sdk.bitcoin_transport import BitcoinHttpTransport, BitcoinTransportFacts
from erpc_sdk.near_transport import NearHttpTransport
from erpc_sdk.tron_transport import TronHttpTransport

CALLS: dict[str, Callable[[ErpcClient, RequestOptions], Awaitable[Any]]] = {
    "solana": lambda client, options: client.solana.rpc.get_slot().send(options),
    "ethereum": lambda client, options: client.ethereum.rpc.eth_block_number().send(options),
    "base": lambda client, options: client.base.rpc.eth_block_number().send(options),
    "bitcoin": lambda client, options: client.bitcoin.rpc.get_block_count().send(options),
    "near": lambda client, options: client.near.rpc.status().send(options),
    "tron": lambda client, options: client.tron.wallet.get_now_block().send(options),
    "sui": lambda client, options: client.sui.grpc.get_service_info().send(options),
    "rest": lambda client, options: client.account.get_token_balance(options),
}


class _Node:
    """Answers HTTP 503 after a delay, and knows whether a request that was given up has ended."""

    def __init__(self, delay: float) -> None:
        self.delay = delay
        self.asked = asyncio.Event()
        self.given_up = False

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.asked.set()
        try:
            await asyncio.sleep(self.delay)
        except asyncio.CancelledError:
            for _ in range(20):  # The end takes a moment. The call must wait for it.
                await asyncio.sleep(0)
            self.given_up = True
            raise
        return httpx.Response(503)


async def _failure(
    name: str, node: _Node, cancel: asyncio.Event | None, timeout: float = 30
) -> Any:
    async with httpx.AsyncClient(transport=httpx.MockTransport(node)) as http:
        client = ErpcClient(ErpcClientConfig("key", timeout=timeout), http_client=http)
        with pytest.raises((ErpcAbortedError, ErpcHttpError, ErpcTimeoutError)) as caught:
            await CALLS[name](client, RequestOptions(cancel_event=cancel))
    assert caught.value.__cause__ is None
    assert caught.value.__context__ is None or caught.value.__suppress_context__
    return caught.value


@pytest.mark.parametrize("name", CALLS)
async def test_a_call_that_is_already_cancelled_is_not_sent(name: str) -> None:
    node, cancel = _Node(0), asyncio.Event()
    cancel.set()
    assert isinstance(await _failure(name, node, cancel), ErpcAbortedError)
    assert not node.asked.is_set()


@pytest.mark.parametrize("name", CALLS)
async def test_cancelling_gives_up_a_call_that_waits_for_its_answer(name: str) -> None:
    node, cancel = _Node(60), asyncio.Event()
    call = asyncio.ensure_future(_failure(name, node, cancel))
    await asyncio.wait_for(node.asked.wait(), 30)
    cancel.set()
    assert isinstance(await call, ErpcAbortedError)
    assert node.given_up


@pytest.mark.parametrize("cancellable", [False, True])
@pytest.mark.parametrize("name", CALLS)
async def test_a_slow_answer_ends_in_a_timeout(name: str, cancellable: bool) -> None:
    node = _Node(60)
    error = await _failure(name, node, asyncio.Event() if cancellable else None, 0.02)
    assert isinstance(error, ErpcTimeoutError)
    assert error.timeout == 0.02
    assert node.given_up


@pytest.mark.parametrize("name", CALLS)
async def test_a_call_that_nobody_cancels_gets_its_answer(name: str) -> None:
    error = await _failure(name, _Node(0), asyncio.Event())
    assert isinstance(error, ErpcHttpError)
    assert error.status == 503


@pytest.mark.parametrize(
    ("status", "content", "error", "message"),
    [
        (None, "", ErpcTransportError, "Unable to reach Sui gRPC-Web endpoint"),
        (302, "application/grpc-web+proto", ErpcHttpError, "ERPC request failed with HTTP 302"),
        (200, "text/html", ErpcInvalidResponseError, "Sui response content type is invalid"),
    ],
)
async def test_sui_says_why_an_answer_cannot_be_used(
    status: int | None, content: str, error: type[Exception], message: str
) -> None:
    def node(_: httpx.Request) -> httpx.Response:
        if status is None:
            raise httpx.ConnectError("node.example")
        return httpx.Response(status, headers={"content-type": content})

    async with httpx.AsyncClient(transport=httpx.MockTransport(node)) as http:
        client = ErpcClient(ErpcClientConfig("key"), http_client=http)
        with pytest.raises(error) as caught:
            await CALLS["sui"](client, RequestOptions())
    assert str(caught.value) == message


SERVICES: dict[str, Callable[..., object]] = {
    "base": lambda endpoint, **settings: _EvmHttpTransport(
        endpoint=endpoint, namespace="base.rpc", **settings
    ),
    "bitcoin": lambda endpoint, **settings: BitcoinHttpTransport(
        facts=BitcoinTransportFacts("https://node.example/bitcoin", (), ()),
        endpoint=endpoint,
        **settings,
    ),
    "near": NearHttpTransport,
    "tron": TronHttpTransport,
    "sui": SuiGrpcWebTransport,
}


@pytest.mark.parametrize("name", SERVICES)
async def test_a_header_that_http_cannot_carry_is_refused_without_its_value(name: str) -> None:
    async with httpx.AsyncClient() as http:
        with pytest.raises(ErpcConfigError) as caught:
            SERVICES[name](
                endpoint="https://node.example/",
                api_key="key",
                headers={"x-note": "pass\u00f8rd"},
                http_client=http,
            )
    assert str(caught.value) == "HTTP headers must contain valid HTTP values"
    assert caught.value.__cause__ is None
    assert caught.value.__context__ is None or caught.value.__suppress_context__


@pytest.mark.parametrize("name", ["bitcoin", "near"])
@pytest.mark.parametrize(
    ("endpoint", "message"),
    [
        ("node.example", "HTTP endpoint must be an absolute HTTP(S) URL"),
        ("ftp://node.example/", "HTTP endpoint must be an absolute HTTP(S) URL"),
        ("https://node.example:port/", "HTTP endpoint must be an absolute HTTP(S) URL"),
        ("https://user@node.example/", "HTTP endpoint must not contain userinfo"),
        ("https://node.example/#", "HTTP endpoint must not contain a fragment"),
    ],
)
async def test_an_endpoint_of_one_service_is_checked(
    name: str, endpoint: str, message: str
) -> None:
    async with httpx.AsyncClient() as http:
        with pytest.raises(ErpcConfigError) as caught:
            SERVICES[name](endpoint=endpoint, api_key="key", http_client=http)
    assert str(caught.value) == message


@pytest.mark.parametrize(
    ("build", "name"),
    [
        (RpcEndpointConfig, "direct endpoint"),
        (SuiGrpcWebEndpointConfig, "Sui gRPC-Web endpoint"),
    ],
)
def test_the_headers_of_a_direct_endpoint_are_checked_and_copied(
    build: Callable[..., Any], name: str
) -> None:
    for headers, problem in (
        ([("x-note", "a")], "must be a mapping"),
        ({"": "a"}, "must contain valid HTTP values"),
        ({"x note": "a"}, "must contain valid HTTP values"),
        ({"x-n\u00f8te": "a"}, "must contain valid HTTP values"),
        ({1: "a"}, "must contain valid HTTP values"),
        ({"x-note": 1}, "must contain valid HTTP values"),
        ({"x-note": "a\nb"}, "must contain valid HTTP values"),
        ({"x-note": "a\x7f"}, "must contain valid HTTP values"),
        ({"x-note": "\u00f8"}, "must contain valid HTTP values"),
    ):
        with pytest.raises(ErpcConfigError) as caught:
            build("https://node.example/", headers=headers)
        assert str(caught.value) == f"{name} headers {problem}"
    headers = {"x-note": "a\tb", "!#$%&'*+-.^_`|~9": ""}
    kept = build("https://node.example/", headers=headers).headers
    assert kept == headers and kept is not headers


@pytest.mark.parametrize(
    "value",
    [
        1,
        "",
        "node.example",
        "ftp://node.example/",
        "https://",
        "https://:443/",
        "https://node.example:port/",
        "https://user:word@node.example/",
        "https://@node.example/",
        "https://node.example/#",
    ],
)
def test_a_root_that_is_not_a_plain_url_is_refused(value: Any) -> None:
    with pytest.raises(ErpcConfigError) as caught:
        SuiGrpcWebEndpointConfig(value)
    assert str(caught.value) == "Sui gRPC-Web endpoint must be an absolute HTTP(S) URL"
    with pytest.raises(ErpcConfigError) as caught:
        ErpcClientConfig("key", sui_endpoint=value)
    assert str(caught.value) == "sui_endpoint must be an absolute HTTP(S) URL"
