"""Of the headers with one name, the last one of the caller is sent, or that of the SDK.

A program that joins two dicts may write a name in several cases.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest

from erpc_sdk import (
    BridgeError,
    ErpcClient,
    ErpcClientConfig,
    ErpcCloudClient,
    ErpcCloudClientConfig,
    ErpcConfigError,
    ErpcHttpError,
    RequestOptions,
    RpcEndpointConfig,
    SuiGrpcWebEndpointConfig,
)
from erpc_sdk.bridge_local._evidence_rpc import _rpc_call
from erpc_sdk.bridge_local._types import LocalRuntime

Headers = dict[str, str]
Call = Callable[[httpx.AsyncClient, Headers], Awaitable[Any]]

_TYPE = {"content-type": "application/json"}
_JSON = _TYPE | {"accept": "application/json"}
_GRPC = dict.fromkeys(("content-type", "accept"), "application/grpc-web+proto")
_GRPC_WEB = _GRPC | {"x-grpc-web": "1"}
_KEY = {"authorization": "Bearer key"}
_REST = _KEY | {"accept": "application/json"}

# The setting for a node of the caller, the call, and what the SDK sets when it goes to ERPC.
_CHAINS: dict[str, tuple[str, Callable[[ErpcClient], Any], Headers]] = {
    "solana": ("solana_rpc", lambda client: client.solana.rpc.get_slot(), _TYPE),
    "ethereum": ("ethereum_rpc", lambda client: client.ethereum.rpc.eth_block_number(), _TYPE),
    "avalanche": ("avalanche_c_rpc", lambda client: client.avalanche.rpc.eth_chain_id(), _TYPE),
    "base": ("base_rpc", lambda client: client.base.rpc.eth_block_number(), _JSON),
    "bitcoin": ("bitcoin_rpc", lambda client: client.bitcoin.rpc.get_block_count(), _JSON | _KEY),
    "near": ("near_rpc", lambda client: client.near.rpc.status(), _JSON),
    "tron": ("tron_rpc", lambda client: client.tron.rpc.eth_block_number(), _JSON),
    "tron-wallet": ("tron_http", lambda client: client.tron.wallet.get_now_block(), _JSON),
    "sui": ("sui_grpc_web", lambda client: client.sui.grpc.get_service_info(), _GRPC_WEB | _KEY),
}


def _hosted(call: Callable[[ErpcClient], Any]) -> Call:
    return lambda http, headers: call(
        ErpcClient(ErpcClientConfig("key", headers=headers), http_client=http)
    ).send()


def _direct(setting: str, call: Callable[[ErpcClient], Any]) -> Call:
    build: Any = SuiGrpcWebEndpointConfig if setting == "sui_grpc_web" else RpcEndpointConfig

    def run(http: httpx.AsyncClient, headers: Headers) -> Awaitable[Any]:
        settings: Any = {setting: build("https://node.example/", headers=headers)}
        request: Awaitable[Any] = call(
            ErpcClient(ErpcClientConfig(**settings), http_client=http)
        ).send()
        return request

    return run


def _cloud(http: httpx.AsyncClient, headers: Headers) -> Awaitable[Any]:
    config = ErpcCloudClientConfig("key", headers=headers)
    return ErpcCloudClient(config, http_client=http).credit.get()


def _bridge(http: httpx.AsyncClient, headers: Headers) -> Awaitable[Any]:
    endpoint = RpcEndpointConfig("https://node.example/", headers=headers)
    runtime = LocalRuntime(None, http, 30, 60)
    return _rpc_call(runtime, endpoint, "eth_chainId", [], RequestOptions())


def _rest(call: Callable[[ErpcClient], Awaitable[Any]]) -> Call:
    return lambda http, headers: call(
        ErpcClient(ErpcClientConfig("key", headers=headers), http_client=http)
    )


_CALLS: dict[str, tuple[Call, Headers]] = {
    **{name: (_hosted(call), own) for name, (_, call, own) in _CHAINS.items()},
    **{
        f"own-{name}": (_direct(setting, call), _GRPC_WEB if name == "sui" else _JSON)
        for name, (setting, call, _) in _CHAINS.items()
    },
    "account": (_rest(lambda client: client.account.get_token_balance()), _REST),
    "usage": (_rest(lambda client: client.usage.get_monthly_api_key_usage("2026-12")), _REST),
    "cloud": (_cloud, _REST),
    "bridge": (_bridge, _JSON),
}


@pytest.mark.parametrize(
    "cases",
    [
        (str.title,),
        (str.lower, str.title),
        (str.title, str.lower),
        (str.title, str.lower, str.upper),
    ],
    ids=["one-case", "lower-case-first", "lower-case-last", "three-cases"],
)
@pytest.mark.parametrize("call_name", _CALLS)
async def test_one_header_of_each_name_is_sent(
    call_name: str, cases: tuple[Callable[[str], str], ...]
) -> None:
    requests: list[httpx.Request] = []

    def refuse(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(503, json={"message": f"no {request.headers['x-note']}"})

    names = ("accept", "content-type", "authorization", "x-grpc-web", "x-note")
    headers = {case(name): f" mine {n}\t" for n, case in enumerate(cases) for name in names}
    call, own = _CALLS[call_name]
    async with httpx.AsyncClient(transport=httpx.MockTransport(refuse)) as http:
        with pytest.raises((BridgeError, ErpcHttpError)) as caught:
            await call(http, headers)
    (request,) = requests
    last = f"mine {len(cases) - 1}"
    sent = {name: request.headers.get_list(name) for name in names}
    assert sent == {name: [own.get(name, last)] for name in names}
    # The reason of a bridge error is never the text of a server.
    refused = None if isinstance(caught.value, BridgeError) else "no [REDACTED]"
    assert caught.value.reason == refused


def test_an_error_for_a_key_that_http_cannot_carry_does_not_hold_it() -> None:
    with pytest.raises(ErpcConfigError) as caught:
        ErpcClient(ErpcClientConfig("schl\u00fcssel"))
    assert str(caught.value) == "HTTP headers must contain valid HTTP values"
    assert caught.value.__context__ is None
