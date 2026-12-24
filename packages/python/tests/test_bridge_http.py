"""One request of the bridge: to the provider, for the source swap, and to the source RPC."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import httpx
import pytest

from erpc_sdk import (
    BridgeError,
    BridgeErrorCode,
    MayanSwiftV2BridgeClient,
    RequestOptions,
    RpcEndpointConfig,
)
from erpc_sdk.bridge._http import _build_request
from erpc_sdk.bridge_local import LocalRuntime
from erpc_sdk.bridge_local._evidence_rpc import _rpc_call
from erpc_sdk.bridge_local._source_swap import _fetch_source_swap

LIMIT = 1024 * 1024


async def _provider(http: httpx.AsyncClient, timeout: float, options: RequestOptions) -> object:
    client = MayanSwiftV2BridgeClient({"timeout": timeout}, http_client=http)
    request = {"sourceChainId": "eip155:1", "sourceTransactionHash": "0x" + "1" * 64}
    return await client.get_status(request, options)


async def _source_swap(http: httpx.AsyncClient, timeout: float, options: RequestOptions) -> object:
    return await _fetch_source_swap(
        LocalRuntime(None, http, timeout, 60), "https://swap.example/", options
    )


async def _source_rpc(http: httpx.AsyncClient, timeout: float, options: RequestOptions) -> object:
    endpoint = RpcEndpointConfig("https://node.example/")
    return await _rpc_call(
        LocalRuntime(None, http, timeout, 60), endpoint, "eth_chainId", [], options
    )


CALLS: dict[str, Callable[[httpx.AsyncClient, float, RequestOptions], Awaitable[object]]] = {
    "provider": _provider,
    "source swap": _source_swap,
    "source RPC": _source_rpc,
}


class _Body(httpx.AsyncByteStream):
    """One chunk, and then the end of the answer or a broken connection."""

    def __init__(self, chunk: bytes, broken: Exception | None = None) -> None:
        self.chunk = chunk
        self.broken = broken
        self.closed = False

    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield self.chunk
        if self.broken is not None:
            raise self.broken

    async def aclose(self) -> None:
        self.closed = True


async def _failure(
    name: str,
    answer: Callable[[httpx.Request], Any],
    cancel: asyncio.Event | None = None,
    timeout: float = 30,
) -> tuple[BridgeErrorCode, int | None]:
    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http:
        with pytest.raises(BridgeError) as caught:
            await CALLS[name](http, timeout, RequestOptions(cancel_event=cancel))
    assert caught.value.__cause__ is None
    return caught.value.code, caught.value.status


class _Silent:
    """Never answers, and knows whether a request that was given up has ended."""

    def __init__(self) -> None:
        self.asked = asyncio.Event()
        self.given_up = False

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.asked.set()
        try:
            await asyncio.sleep(60)
        finally:
            for _ in range(20):  # The end takes a moment. The call must wait for it.
                await asyncio.sleep(0)
            self.given_up = True
        raise AssertionError("nobody waits this long")


@pytest.mark.parametrize("name", CALLS)
async def test_a_call_ends_when_it_is_cancelled_or_out_of_time(name: str) -> None:
    node, cancel = _Silent(), asyncio.Event()
    cancel.set()
    assert await _failure(name, node, cancel) == (BridgeErrorCode.ABORTED, None)
    assert not node.asked.is_set()

    cancel = asyncio.Event()
    call = asyncio.ensure_future(_failure(name, node, cancel))
    await asyncio.wait_for(node.asked.wait(), 30)
    cancel.set()
    assert await call == (BridgeErrorCode.ABORTED, None)
    assert node.given_up

    for event in (None, asyncio.Event()):
        node = _Silent()
        assert await _failure(name, node, event, 0.02) == (BridgeErrorCode.TIMEOUT, None)
        assert node.given_up


@pytest.mark.parametrize("cancellable", [False, True])
@pytest.mark.parametrize("name", CALLS)
async def test_cancelling_the_task_of_the_caller_ends_the_request(
    name: str, cancellable: bool
) -> None:
    node = _Silent()
    options = RequestOptions(cancel_event=asyncio.Event() if cancellable else None)
    async with httpx.AsyncClient(transport=httpx.MockTransport(node)) as http:
        call = asyncio.ensure_future(CALLS[name](http, 30, options))
        await asyncio.wait_for(node.asked.wait(), 30)
        call.cancel()
        with pytest.raises(asyncio.CancelledError):
            await call
    assert node.given_up


@pytest.mark.parametrize("name", CALLS)
async def test_a_call_that_is_cancelled_with_its_task_says_that_it_was_aborted(name: str) -> None:
    node, cancel = _Silent(), asyncio.Event()
    call = asyncio.ensure_future(_failure(name, node, cancel))
    await asyncio.wait_for(node.asked.wait(), 30)
    cancel.set()
    call.cancel()
    assert await call == (BridgeErrorCode.ABORTED, None)
    assert node.given_up


TRANSPORT = {
    "provider": BridgeErrorCode.PROVIDER_TRANSPORT,
    "source swap": BridgeErrorCode.PROVIDER_TRANSPORT,
    "source RPC": BridgeErrorCode.SOURCE_RPC_TRANSPORT,
}
INVALID = {
    "provider": BridgeErrorCode.PROVIDER_INVALID_RESPONSE,
    "source swap": BridgeErrorCode.PROVIDER_INVALID_RESPONSE,
    "source RPC": BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE,
}


@pytest.mark.parametrize(
    ("body", "codes"),
    [
        (lambda: _Body(b'{"jsonrpc":"2.0","id":1,"result":"\xff"}'), INVALID),
        # The limit is reached, but not passed: the reader goes on until the connection breaks.
        (lambda: _Body(b" " * LIMIT, httpx.ReadError("cut")), TRANSPORT),
        (lambda: _Body(b" " * (LIMIT + 1), httpx.ReadError("cut")), INVALID),
        # The HTTP client gave up on the answer. The time limit of the SDK was not reached.
        (lambda: _Body(b"{", TimeoutError()), TRANSPORT),
    ],
    ids=["not UTF-8", "as long as allowed", "too long", "given up by the client"],
)
@pytest.mark.parametrize("name", CALLS)
async def test_a_body_is_bounded_and_always_closed(
    name: str, body: Callable[[], _Body], codes: dict[str, BridgeErrorCode]
) -> None:
    stream = body()
    code = await _failure(name, lambda _: httpx.Response(200, stream=stream))
    assert code == (codes[name], None)
    assert stream.closed


@pytest.mark.parametrize(
    ("url", "headers", "body"),
    [
        ("https://node.example/" + "a" * 70_000, {}, None),
        ("https://node.example/", {"x-note": "\u00f8"}, None),
        ("https://node.example/", {"x-note": None}, None),
        ("https://node.example/", {}, "\ud800"),
    ],
    ids=["long URL", "header with another letter", "header without a value", "half a character"],
)
def test_a_request_that_http_cannot_carry_is_not_built(
    url: str, headers: Any, body: str | None
) -> None:
    assert _build_request("POST", url, headers, {}, body) is None


@pytest.mark.parametrize(
    ("name", "status", "code", "shown"),
    [
        ("provider", 302, BridgeErrorCode.PROVIDER_TRANSPORT, None),
        ("provider", 404, BridgeErrorCode.STATUS_NOT_FOUND, None),
        ("provider", 503, BridgeErrorCode.PROVIDER_HTTP, 503),
        ("source swap", 302, BridgeErrorCode.PROVIDER_HTTP, None),
        ("source swap", 503, BridgeErrorCode.PROVIDER_HTTP, None),
        ("source RPC", 302, BridgeErrorCode.SOURCE_RPC_TRANSPORT, None),
        ("source RPC", 503, BridgeErrorCode.SOURCE_RPC_TRANSPORT, None),
    ],
)
async def test_a_refusal_is_reported_and_its_body_closed(
    name: str, status: int, code: BridgeErrorCode, shown: int | None
) -> None:
    stream = _Body(b"{}")
    answer = httpx.Response(status, headers={"location": "https://other.example/"}, stream=stream)
    assert await _failure(name, lambda _: answer) == (code, shown)
    assert stream.closed
