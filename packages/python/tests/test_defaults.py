"""What applies when a program leaves a value out. All languages share the table of these values."""

from __future__ import annotations

import asyncio
import inspect
import json
import socket
import time
from collections.abc import Callable
from dataclasses import fields
from functools import partial
from pathlib import Path
from typing import Any

import httpx
import pytest
from websockets.asyncio.server import serve

from erpc_sdk import (
    BridgeError,
    BridgeErrorCode,
    ErpcClient,
    ErpcClientConfig,
    ErpcCloudClient,
    ErpcCloudClientConfig,
    ErpcConfigError,
    ErpcInvalidResponseError,
    ErpcNotConfiguredError,
    ErpcTimeoutError,
    ErpcTransportError,
    MayanSwiftV2BridgeClient,
    NearRpcClient,
    RpcEndpointConfig,
    SuiGrpcWebEndpointConfig,
)
from erpc_sdk.near_transport import NearHttpTransport
from erpc_sdk.types import RpcBatchCall

_FIXTURES = Path(__file__).resolve().parents[3] / "registry" / "fixtures"


def _fixture(name: str) -> dict[str, Any]:
    value: dict[str, Any] = json.loads((_FIXTURES / name).read_text(encoding="utf-8"))
    return value


@pytest.mark.parametrize("missing", [None, " "])
def test_an_error_for_a_missing_key_says_where_to_create_it(missing: Any) -> None:
    with pytest.raises(ErpcConfigError) as rpc:
        ErpcClientConfig(missing)
    with pytest.raises(ErpcConfigError) as cloud:
        ErpcCloudClientConfig(missing)
    assert str(rpc.value) == (
        "api_key must not be empty; create an RPC key at "
        "https://dashboard.erpc.global/en/user/settings/rpc-keys, "
        "or set the endpoint of your own node, such as solana_rpc"
    )
    assert str(cloud.value) == (
        "access_token must not be empty; create an API key at "
        "https://dashboard.erpc.global/en/user/settings/api-keys"
    )


@pytest.mark.parametrize(
    ("config", "name"), [(ErpcClientConfig, "api_key"), (ErpcCloudClientConfig, "access_token")]
)
@pytest.mark.parametrize("key", [5, b"key"])
def test_a_key_that_is_not_text_is_refused(config: Any, name: str, key: Any) -> None:
    with pytest.raises(ErpcConfigError, match=f"^{name} must be a string$"):
        config(key)


_DEFAULTS = _fixture("default-values.json")


def _bridge_input(case_id: str) -> dict[str, Any]:
    """What a local bridge build starts from, with a quote that Mayan signed."""
    fixture = _fixture("mayan-swift-v2-local-build-cases.json")
    case = next(case for case in fixture["cases"] if case["caseId"] == case_id)
    quote = next(quote for quote in fixture["quotes"] if quote["quoteId"] == case["quoteId"])
    context = {key: value for key, value in case["context"].items() if key != "quoteRef"}
    return {**context, "quote": quote["normalizedQuote"]}


_EVM_CHAINS = (
    "ethereum",
    "avalanche",
    "base",
    "arbitrum",
    "polygon",
    "bsc",
    "optimism",
    "kaia",
    "soneium",
    "monad",
    "hyperliquid",
    "arc",
    "robinhood",
    "tron",
)


def _chain_calls(client: ErpcClient) -> dict[str, Callable[[], Any]]:
    """One call to each chain."""
    return {
        **{name: getattr(client, name).rpc.eth_chain_id for name in _EVM_CHAINS},
        "solana": client.solana.rpc.get_slot,
        "bitcoin": client.bitcoin.rpc.get_block_count,
        "near": client.near.rpc.status,
        "sui": client.sui.grpc.get_service_info,
        "tronWallet": client.tron.wallet.get_now_block,
        "solanaWebSocket": partial(client.solana.subscriptions.account_subscribe, "address"),
        "ethereumWebSocket": partial(client.ethereum.subscriptions.subscribe, "newHeads"),
        "avalancheWebSocket": partial(client.avalanche.subscriptions.subscribe, "newHeads"),
        "baseWebSocket": partial(client.base.subscriptions.subscribe, "newHeads"),
    }


def _bridge_calls(
    bridge: MayanSwiftV2BridgeClient, monkeypatch: pytest.MonkeyPatch
) -> dict[str, Callable[[], Any]]:
    """One call to each service of the bridge, 60 seconds before the deadline of a quote."""
    source_swap = _bridge_input("prepare-eurc-ethereum-to-solana")
    transfer = _bridge_input("prepare-usdc-solana-to-ethereum")
    quote = source_swap["quote"]
    monkeypatch.setattr(time, "time", lambda: int(transfer["quote"]["deadline"]) - 60)

    async def build() -> Any:
        plan = await bridge.prepare_source_swap(transfer)  # This sends no request.
        return await bridge.build_local_unsigned({**transfer, "sourceSwapPlan": plan})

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
    return {
        "bridgeQuote": lambda: bridge.quote_exact_input(request),
        "bridgeStatus": lambda: bridge.get_status(status),
        "bridgeSourceSwap": lambda: bridge.prepare_source_swap(source_swap),
        "bridgeOwnNode": build,
    }


async def _answer(call: Callable[[], Any]) -> Any:
    pending = call()
    return await (pending if inspect.isawaitable(pending) else pending.send())


@pytest.mark.asyncio
async def test_each_service_is_asked_at_its_documented_address(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked = ""

    def record(request: httpx.Request) -> httpx.Response:
        nonlocal asked
        asked = f"{request.url.scheme}://{request.url.host}{request.url.path}"
        raise httpx.ConnectError("recorded")

    async with httpx.AsyncClient(transport=httpx.MockTransport(record)) as http:
        client = ErpcClient(ErpcClientConfig("test-secret"), http_client=http)
        cloud = ErpcCloudClient(ErpcCloudClientConfig("test-secret"), http_client=http)
        bridge = MayanSwiftV2BridgeClient(http_client=http)
        near = NearRpcClient(NearHttpTransport(api_key="test-secret", http_client=http))
        index = client.avalanche.index
        calls: dict[str, Callable[[], Any]] = {
            **_chain_calls(client),
            "avalancheCChainBlocks": lambda: index.c_chain_blocks.raw("index.getLastAccepted"),
            "avalanchePChainBlocks": lambda: index.p_chain_blocks.raw("index.getLastAccepted"),
            "avalancheXChainBlocks": lambda: index.x_chain_blocks.raw("index.getLastAccepted"),
            "avalancheXChainTransactions": lambda: index.x_chain_transactions.raw(
                "index.getLastAccepted"
            ),
            "nearAlone": near.status,
            "account": client.account.get_token_balance,
            "usage": client.usage.get_monthly_api_key_usage,
            "cloudUsage": cloud.usage.get_monthly_api_key_usage,
            "cloudCatalog": cloud.catalog.list,
            "cloudCredit": cloud.credit.get,
            "cloudResources": cloud.resources.list,
            "cloudResource": lambda: cloud.resources.get("vps1"),
            "cloudResourceStatus": lambda: cloud.resources.get_status("vps1"),
            **_bridge_calls(bridge, monkeypatch),
        }
        found: dict[str, str] = {}
        documented = {**_DEFAULTS["addresses"], "nearAlone": _DEFAULTS["addresses"]["near"]}
        for name in documented:
            asked = ""
            with pytest.raises((BridgeError, ErpcTransportError)):
                await _answer(calls[name])
            found[name] = asked
        sockets = {
            name: getattr(client, name).subscriptions._transport.endpoint
            for name in _DEFAULTS["webSockets"]
        }
    assert found == documented
    assert sockets == _DEFAULTS["webSockets"]


@pytest.mark.asyncio
async def test_the_time_limit_of_a_client_ends_each_of_its_requests() -> None:
    limit = 0.05
    with socket.create_server(("127.0.0.1", 0)) as silent:
        address = f"127.0.0.1:{silent.getsockname()[1]}"
        url = f"http://{address}"
        node = RpcEndpointConfig(url)
        node_with_websocket = RpcEndpointConfig(url, websocket_url=f"ws://{address}")
        own_nodes: dict[str, Any] = {
            field.name: node
            for field in fields(ErpcClientConfig)
            if field.name.endswith(("_rpc", "_http"))
        }
        for name in ("solana_rpc", "ethereum_rpc", "avalanche_c_rpc", "base_rpc"):
            own_nodes[name] = node_with_websocket
        own_nodes["sui_grpc_web"] = SuiGrpcWebEndpointConfig(url)
        hosts: dict[str, Any] = {
            field.name: url for field in fields(ErpcClientConfig) if field.name.endswith("endpoint")
        }
        async with (
            ErpcClient(ErpcClientConfig("test-secret", timeout=limit, **hosts)) as hosted,
            ErpcClient(ErpcClientConfig(timeout=limit, **own_nodes)) as own,
            ErpcCloudClient(ErpcCloudClientConfig("test-secret", url, timeout=limit)) as cloud,
        ):
            calls = {
                **_chain_calls(hosted),
                **{f"own {name}": call for name, call in _chain_calls(own).items()},
                "index": lambda: hosted.avalanche.index.x_chain_blocks.raw("index.getLastAccepted"),
                "account": hosted.account.get_token_balance,
                "usage": hosted.usage.get_monthly_api_key_usage,
                "cloud": cloud.credit.get,
            }
            errors = await asyncio.gather(*map(_answer, calls.values()), return_exceptions=True)
    limits = [getattr(error, "timeout", error) for error in errors]
    assert dict(zip(calls, limits, strict=True)) == dict.fromkeys(calls, limit)


@pytest.mark.asyncio
async def test_the_time_limit_of_a_client_ends_a_subscription_without_an_answer() -> None:
    async with serve(lambda connection: connection.wait_closed(), "127.0.0.1", 0) as server:
        address = f"127.0.0.1:{server.sockets[0].getsockname()[1]}"
        node = RpcEndpointConfig(f"http://{address}", websocket_url=f"ws://{address}")
        async with ErpcClient(ErpcClientConfig(timeout=0.5, ethereum_rpc=node)) as client:
            async with asyncio.timeout(5):
                with pytest.raises(ErpcTimeoutError) as raised:
                    await client.ethereum.subscriptions.subscribe("newHeads")
    assert raised.value.timeout == 0.5


@pytest.mark.asyncio
async def test_the_time_limit_of_a_bridge_client_ends_each_of_its_requests(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def silent(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(60)
        raise AssertionError

    async with httpx.AsyncClient(transport=httpx.MockTransport(silent)) as http:
        node = {"solana_rpc": {"http_url": "https://node.example.test"}}
        config = {"timeout": 0.05, "local_build": node}
        bridge = MayanSwiftV2BridgeClient(config, http_client=http)
        for call in _bridge_calls(bridge, monkeypatch).values():
            async with asyncio.timeout(5):
                with pytest.raises(BridgeError) as raised:
                    await call()
            assert raised.value.code == BridgeErrorCode.TIMEOUT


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
