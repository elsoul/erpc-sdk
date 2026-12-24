"""A batch that keeps the result of each call, on every transport that has a batch."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest

from erpc_sdk import (
    BitcoinRpcClient,
    ErpcAbortedError,
    ErpcClient,
    ErpcClientConfig,
    ErpcConfigError,
    ErpcError,
    ErpcHttpError,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    ErpcNotConfiguredError,
    EthereumRpcNamespace,
    HttpJsonRpcTransport,
    NearRpcClient,
    RequestOptions,
    RpcEndpointConfig,
)
from erpc_sdk.bitcoin_transport import BitcoinHttpTransport
from erpc_sdk.near_transport import NearHttpTransport

_ROOT = Path(__file__).resolve().parents[3]
_FIXTURE = json.loads((_ROOT / "registry" / "fixtures" / "batch-settled-cases.json").read_text())
_CALLS = _FIXTURE["calls"]
_CASES = pytest.mark.parametrize("case", _FIXTURE["cases"], ids=lambda case: case["caseId"])
# Each of these reads the answer to a batch in its own way.
_CHAINS = pytest.mark.parametrize("chain", ["solana", "base", "bitcoin", "near"])
_SERVICES = pytest.mark.parametrize("chain", ["bitcoin", "near"])
_KINDS = {
    "http": ErpcHttpError,
    "invalid-response": ErpcInvalidResponseError,
    "json-rpc": ErpcJsonRpcError,
}
_URL = "https://node.example.test/"

Calls = list[dict[str, Any]]


@asynccontextmanager
async def _answering(
    chain: str, answer: Callable[[Calls], httpx.Response], api_key: str | None = None
) -> AsyncIterator[tuple[Any, list[Calls]]]:
    """The RPC client of one chain, and each batch that its endpoint received."""
    received: list[Calls] = []

    def handler(request: httpx.Request) -> httpx.Response:
        received.append(json.loads(request.content))
        return answer(received[-1])

    if api_key is None:
        config = ErpcClientConfig(**{f"{chain}_rpc": RpcEndpointConfig(_URL)})
    else:
        hosted = "endpoint" if chain in {"solana", "bitcoin"} else f"{chain}_endpoint"
        config = ErpcClientConfig(api_key, **{hosted: _URL})
    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    async with http, ErpcClient(config, http_client=http) as client:
        yield getattr(client, chain).rpc, received


def _list(*items: dict[str, Any]) -> httpx.Response:
    return httpx.Response(200, json=[{"jsonrpc": "2.0", **item} for item in items])


def _answer(case: Any, calls: Calls) -> httpx.Response:
    if "body" in case:
        return httpx.Response(case.get("status", 200), json=case["body"])
    return _list(
        *(
            {**item, "id": calls[item["call"]]["id"]} if "call" in item else item
            for item in case["response"]
        )
    )


def _check(error: object, expected: Any) -> None:
    assert type(error) is _KINDS[expected["kind"]]
    seen = {
        "code": getattr(error, "rpc_code", None),
        "data": getattr(error, "data", None),
        "message": str(error),
        "status": getattr(error, "status", None),
    }
    assert {field: seen[field] for field in seen.keys() & expected} == {
        field: expected[field] for field in seen.keys() & expected
    }
    if "hidden" in expected:
        assert expected["hidden"] not in f"{error!r} {seen}"


@_CHAINS
@_CASES
async def test_each_call_keeps_its_own_result(case: Any, chain: str) -> None:
    async with _answering(chain, lambda calls: _answer(case, calls), case.get("apiKey")) as (
        rpc,
        received,
    ):
        batch = rpc.batch(_CALLS)
        if failure := case.get("failure"):
            with pytest.raises(ErpcError) as captured:
                await batch.send_settled()
            _check(captured.value, failure)
        else:
            settled = await batch.send_settled()
            for result, expected in zip(settled, case["settled"], strict=True):
                if "error" in expected:
                    _check(result, expected["error"])
                    assert result.__traceback__ is None
                else:
                    assert result == expected["value"]
            failure = next((item["error"] for item in case["settled"] if "error" in item), None)
        if failure:
            with pytest.raises(ErpcError) as captured:
                await batch.send()
            _check(captured.value, failure)
        else:
            assert await batch.send() == settled
    assert [[call["method"] for call in calls] for calls in received] == [
        [call["method"] for call in _CALLS]
    ] * 2


@_CHAINS
@pytest.mark.parametrize(
    "stray",
    [
        {"id": 987654321, "result": 1},
        {"id": None, "error": {"code": -32600, "message": "Invalid Request"}},
    ],
    ids=["unknown-id", "no-id"],
)
async def test_an_answer_that_names_no_call_fails_all_of_them(stray: Any, chain: str) -> None:
    def answer(calls: Calls) -> httpx.Response:
        return _list(*({"id": call["id"], "result": 1} for call in calls[:2]), stray)

    async with _answering(chain, answer) as (rpc, _):
        with pytest.raises(ErpcInvalidResponseError):
            await rpc.batch(_CALLS).send_settled()


@_CHAINS
async def test_send_still_raises_an_error_of_a_call_before_it_finds_an_unknown_answer(
    chain: str,
) -> None:
    def answer(calls: Calls) -> httpx.Response:
        first = {"id": calls[0]["id"], "error": {"code": -1, "message": "first"}}
        return _list(first, {"id": calls[1]["id"], "result": 1}, {"id": 987654321, "result": 1})

    async with _answering(chain, answer) as (rpc, _):
        with pytest.raises(ErpcJsonRpcError, match="first"):
            await rpc.batch(_CALLS).send()


@_SERVICES
async def test_send_still_refuses_an_incomplete_answer_before_it_reads_it(chain: str) -> None:
    def answer(calls: Calls) -> httpx.Response:
        return _list({"id": calls[0]["id"], "error": {"code": -1, "message": "first"}})

    async with _answering(chain, answer) as (rpc, _):
        with pytest.raises(ErpcInvalidResponseError, match="incomplete"):
            await rpc.batch(_CALLS).send()


@_CHAINS
async def test_settles_only_what_it_can_send(chain: str) -> None:
    async with _answering(chain, lambda _: httpx.Response(500)) as (rpc, received):
        assert await rpc.batch([]).send_settled() == []
        with pytest.raises(ErpcInvalidResponseError, match="at most"):
            await rpc.batch([{"method": "a"}] * 257).send_settled()
        assert received == []
    async with ErpcClient(ErpcClientConfig(tron_rpc=RpcEndpointConfig(_URL))) as client:
        rpc = getattr(client, chain).rpc
        with pytest.raises(ErpcNotConfiguredError):
            await rpc.batch(_CALLS).send_settled()
        if chain in {"solana", "base"}:
            assert await rpc.batch([]).send_settled() == []


@pytest.mark.parametrize(
    ("client", "transport"),
    [
        (EthereumRpcNamespace, HttpJsonRpcTransport),
        (BitcoinRpcClient, BitcoinHttpTransport),
        (NearRpcClient, NearHttpTransport),
    ],
)
@pytest.mark.parametrize("on_one_object", [False, True], ids=["class", "object"])
async def test_a_transport_that_replaces_only_batch_is_not_bypassed(
    client: Any, transport: Any, on_one_object: bool
) -> None:
    class OwnTransport(transport):  # type: ignore[misc]
        def __init__(self) -> None:
            pass

    async def batch(calls: Any, options: Any = None) -> list[Any]:
        return [call["method"] for call in calls]

    own = OwnTransport()
    owner: Any = own if on_one_object else OwnTransport
    owner.batch = staticmethod(batch)
    pending = client(own).batch(_CALLS)
    assert await pending.send() == [call["method"] for call in _CALLS]
    with pytest.raises(ErpcConfigError, match="does not support send_settled"):
        await pending.send_settled()


@_SERVICES
async def test_one_call_has_nothing_to_settle(chain: str) -> None:
    async with _answering(chain, lambda _: httpx.Response(500)) as (rpc, received):
        with pytest.raises(ErpcConfigError, match="Only a batch"):
            await rpc.raw("status").send_settled()
        assert received == []


@_CHAINS
async def test_a_batch_can_be_sent_again_at_the_same_time_and_cancelled(chain: str) -> None:
    async with _answering(
        chain, lambda calls: _list(*({"id": call["id"], "result": call["id"]} for call in calls))
    ) as (rpc, received):
        batch = rpc.batch(_CALLS)
        both = await asyncio.gather(batch.send_settled(), batch.send_settled())
        assert sorted(sum(both, [])) == [1, 2, 3, 4, 5, 6]
        cancelled = asyncio.Event()
        cancelled.set()
        with pytest.raises(ErpcAbortedError):
            await batch.send_settled(RequestOptions(cancel_event=cancelled))
        assert len(received) == 2
