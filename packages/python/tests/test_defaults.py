"""What applies when a program leaves a value out. All languages share the table of these values."""

from __future__ import annotations

import inspect
import json
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest

from erpc_sdk import (
    BridgeError,
    ErpcClient,
    ErpcClientConfig,
    ErpcCloudClient,
    ErpcCloudClientConfig,
    ErpcInvalidResponseError,
    ErpcNotConfiguredError,
    ErpcTransportError,
    MayanSwiftV2BridgeClient,
    NearRpcClient,
    RpcEndpointConfig,
)
from erpc_sdk.near_transport import NearHttpTransport
from erpc_sdk.types import RpcBatchCall

_FIXTURES = Path(__file__).resolve().parents[3] / "registry" / "fixtures"


def _fixture(name: str) -> dict[str, Any]:
    value: dict[str, Any] = json.loads((_FIXTURES / name).read_text(encoding="utf-8"))
    return value


_DEFAULTS = _fixture("default-values.json")


def _source_swap() -> dict[str, Any]:
    """What a local bridge build starts from, with a quote that Mayan signed."""
    fixture = _fixture("mayan-swift-v2-local-build-cases.json")
    case = next(
        case for case in fixture["cases"] if case["caseId"] == "prepare-eurc-ethereum-to-solana"
    )
    quote = next(quote for quote in fixture["quotes"] if quote["quoteId"] == case["quoteId"])
    context = {key: value for key, value in case["context"].items() if key != "quoteRef"}
    return {**context, "quote": quote["normalizedQuote"]}


@pytest.mark.asyncio
async def test_each_service_is_asked_at_its_documented_address(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked = ""

    def record(request: httpx.Request) -> httpx.Response:
        nonlocal asked
        asked = f"{request.url.scheme}://{request.url.host}{request.url.path}"
        raise httpx.ConnectError("recorded")

    source_swap = _source_swap()
    quote = source_swap["quote"]
    monkeypatch.setattr(time, "time", lambda: int(quote["deadline"]) - 60)
    request = {
        key: quote[key]
        for key in (
            "sourceChainId",
            "destinationChainId",
            "sourceTokenDeploymentId",
            "destinationTokenDeploymentId",
            "amountIn",
            "slippageBps",
        )
    }
    status = {"sourceChainId": "eip155:1", "sourceTransactionHash": "0x" + "1" * 64}

    async with httpx.AsyncClient(transport=httpx.MockTransport(record)) as http:
        client = ErpcClient(ErpcClientConfig("test-secret"), http_client=http)
        cloud = ErpcCloudClient(ErpcCloudClientConfig("test-secret"), http_client=http)
        bridge = MayanSwiftV2BridgeClient(http_client=http)
        near = NearRpcClient(NearHttpTransport(api_key="test-secret", http_client=http))
        calls: dict[str, Callable[[], Any]] = {
            "solana": client.solana.rpc.get_slot,
            "bitcoin": client.bitcoin.rpc.get_block_count,
            "near": client.near.rpc.status,
            "nearAlone": near.status,
            "sui": client.sui.grpc.get_service_info,
            "account": client.account.get_token_balance,
            "usage": client.usage.get_monthly_api_key_usage,
            "cloudUsage": cloud.usage.get_monthly_api_key_usage,
            "bridgeQuote": lambda: bridge.quote_exact_input(request),
            "bridgeStatus": lambda: bridge.get_status(status),
            "bridgeSourceSwap": lambda: bridge.prepare_source_swap(source_swap),
        }
        found: dict[str, str] = {}
        documented = {**_DEFAULTS["addresses"], "nearAlone": _DEFAULTS["addresses"]["near"]}
        for name in documented:
            call = calls.get(name) or getattr(client, name).rpc.eth_chain_id
            asked = ""
            with pytest.raises((BridgeError, ErpcTransportError)):
                pending = call()
                await (pending if inspect.isawaitable(pending) else pending.send())
            found[name] = asked
    assert found == documented


@pytest.mark.asyncio
async def test_a_batch_holds_the_documented_number_of_calls() -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        calls = json.loads(request.content)
        return httpx.Response(
            200, json=[{"jsonrpc": "2.0", "id": call["id"], "result": 1} for call in calls]
        )

    limit = _DEFAULTS["batchLimit"]
    calls: list[RpcBatchCall] = [{"method": "method"} for _ in range(limit + 1)]
    node = RpcEndpointConfig("https://node.example.test")
    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http:
        hosted = ErpcClient(ErpcClientConfig("test-secret"), http_client=http)
        nodes = ErpcClientConfig(ethereum_rpc=node, bitcoin_rpc=node, near_rpc=node)
        direct = ErpcClient(nodes, http_client=http)
        for rpc, size in (
            (hosted.ethereum.rpc, limit),
            (hosted.avalanche.rpc, limit),
            (hosted.bitcoin.rpc, 100),
            (hosted.near.rpc, 100),
            (direct.ethereum.rpc, limit),
            (direct.bitcoin.rpc, 100),
            (direct.near.rpc, 100),
        ):
            assert len(await rpc.batch(calls[:size]).send()) == size
            with pytest.raises(ErpcInvalidResponseError):
                await rpc.batch(calls[: size + 1]).send()
        with pytest.raises(ErpcNotConfiguredError):
            await direct.avalanche.rpc.batch(calls[1:]).send()
        with pytest.raises(ErpcInvalidResponseError):
            await direct.avalanche.rpc.batch(calls).send()
