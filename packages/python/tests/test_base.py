from __future__ import annotations

import json

import httpx
import pytest

from erpc_sdk import ErpcClient, ErpcClientConfig, base
from erpc_sdk.arbitrum import create_arbitrum_client
from erpc_sdk.base import BaseClient, BaseRpcClient, _EvmHttpTransport, create_base_client
from erpc_sdk.config import RpcEndpointConfig
from erpc_sdk.errors import ErpcHttpError, ErpcJsonRpcError, ErpcNotConfiguredError


def _client(transport: _EvmHttpTransport) -> BaseClient:
    return create_base_client(transport)


def _response(request: httpx.Request, result: str) -> httpx.Response:
    body = json.loads(request.content)
    return httpx.Response(
        200,
        json={"jsonrpc": "2.0", "id": body["id"], "result": result},
    )


@pytest.mark.asyncio
async def test_base_direct_facade_preserves_target_scoped_headers() -> None:
    received: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        received.append(request)
        return _response(request, "0x2105")

    http = httpx.AsyncClient(
        transport=httpx.MockTransport(handler),
        params={"ambient": "must-not-forward"},
        headers={"X-Client-Default": "must-not-forward"},
        auth=httpx.BasicAuth("ambient-user", "ambient-pass"),
        cookies={"ambient-cookie": "must-not-forward"},
        follow_redirects=True,
    )
    direct = RpcEndpointConfig(
        "https://customer.example/base/path?token=a%2Fb&region=eu",
        headers={"authorization": "Bearer direct-secret", "x-chain-scope": "base-only"},
    )
    transport = _EvmHttpTransport(
        endpoint=direct,
        http_client=http,
        namespace="base.rpc",
    )
    client = _client(transport)
    try:
        assert isinstance(client.rpc, BaseRpcClient)
        assert BaseClient(client.rpc) == BaseClient(client.rpc)
        assert isinstance(create_arbitrum_client(transport).rpc, BaseRpcClient)
        with pytest.raises(ErpcNotConfiguredError):
            await client.subscriptions.subscribe("newHeads")
        assert await client.rpc.eth_chain_id().send() == "0x2105"
        assert await client.rpc.eth_get_balance("0xabc", "latest").send() == "0x2105"
        assert (
            await client.rpc.eth_call({"to": "0xabc"}, "latest", {"0xabc": {}}).send() == "0x2105"
        )
        assert len(received) == 3
        assert str(received[0].url) == "https://customer.example/base/path?token=a%2Fb&region=eu"
        assert all(
            request.headers["authorization"] == "Bearer direct-secret" for request in received
        )
        assert all(request.headers["x-chain-scope"] == "base-only" for request in received)
        assert all("x-client-default" not in request.headers for request in received)
        assert all("cookie" not in request.headers for request in received)
        assert all(request.url.params.get("ambient") is None for request in received)
        assert transport.endpoint == "https://customer.example/"
        request_bodies = [json.loads(request.content) for request in received]
        assert request_bodies[0]["params"] == []
        assert request_bodies[1]["params"] == ["0xabc", "latest"]
        assert request_bodies[2]["params"] == [{"to": "0xabc"}, "latest", {"0xabc": {}}]
    finally:
        await http.aclose()


@pytest.mark.asyncio
async def test_base_hosted_root_uses_query_key_and_no_extra_suffix() -> None:
    received: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        received.append(request)
        return _response(request, "0x2105")

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    transport = _EvmHttpTransport(
        api_key="shared-secret",
        endpoint="https://edge.example/base?region=eu",
        headers={"x-global": "hosted-only"},
        http_client=http,
        namespace="base.rpc",
    )
    client = _client(transport)
    try:
        await client.rpc.eth_chain_id().send()
        request = received[0]
        assert str(request.url) == "https://edge.example/base?region=eu&api-key=shared-secret"
        assert request.url.params["api-key"] == "shared-secret"
        assert request.headers["x-global"] == "hosted-only"
        assert transport.endpoint == "https://edge.example/"
    finally:
        await http.aclose()


@pytest.mark.asyncio
async def test_base_unconfigured_and_redirect_are_local_and_single_attempt() -> None:
    request_count = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal request_count
        request_count += 1
        return httpx.Response(307, headers={"location": "https://redirect.example/other"})

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler), follow_redirects=True)
    endpoint = "https://base.example/"
    unavailable = _EvmHttpTransport(endpoint=endpoint, http_client=http, namespace="base.rpc")
    with pytest.raises(ErpcNotConfiguredError) as captured:
        await _client(unavailable).rpc.eth_chain_id().send()
    assert captured.value.namespace == "base.rpc"
    assert request_count == 0

    transport = _EvmHttpTransport(
        endpoint=endpoint, api_key="key", http_client=http, namespace="base.rpc"
    )
    try:
        with pytest.raises(ErpcHttpError) as captured:
            await _client(transport).rpc.eth_chain_id().send()
        assert captured.value.status == 307
        assert request_count == 1
    finally:
        await http.aclose()


@pytest.mark.asyncio
async def test_base_rpc_error_redacts_direct_credentials() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "jsonrpc": "2.0",
                "id": body["id"],
                "error": {
                    "code": -32000,
                    "message": "node-secret",
                    "data": {"node-secret": "node-secret"},
                },
            },
        )

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    direct = RpcEndpointConfig(
        "https://customer.example/base?node-secret=encoded",
        headers={"authorization": "Bearer node-secret"},
    )
    transport = _EvmHttpTransport(endpoint=direct, http_client=http, namespace="base.rpc")
    try:
        with pytest.raises(ErpcJsonRpcError) as captured:
            await _client(transport).rpc.eth_chain_id().send()
        assert "node-secret" not in str(captured.value)
        assert "node-secret" not in repr(captured.value.data)
    finally:
        await http.aclose()


def test_names_of_the_released_module_stay_importable() -> None:
    contract = {
        "clientContracts": [
            {
                "clientContractId": "client",
                "endpointModes": [{"mode": "hosted", "defaultTarget": "https://base.example/"}],
                "methodSetId": "reads",
            }
        ],
        "methodSets": [
            {
                "methodSetId": "reads",
                "capabilities": [
                    {
                        "wireOperation": "eth_chainId",
                        "publicNames": {"python": "eth_chain_id"},
                    }
                ],
            }
        ],
    }
    facts = base.sealed_evm_transport_facts(contract, "client")
    assert isinstance(facts, base.SealedEvmTransportFacts)
    assert facts.wire_method("eth_chain_id") == "eth_chainId"
    client = ErpcClient(ErpcClientConfig("key"))
    assert isinstance(client.base.rpc, base.SealedEvmRpcClient)
    assert isinstance(client.tron.rpc, base.SealedEvmRpcClient)
