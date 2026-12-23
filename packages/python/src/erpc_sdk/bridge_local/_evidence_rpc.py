"""One bounded read from the source chain's RPC endpoint."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import cast

from ..bridge._errors import BridgeError, BridgeErrorCode, _fail
from ..bridge._http import _build_request, _exchange
from ..bridge._request import ETHEREUM_CHAIN_ID
from ..bridge._strict_json import _MISSING, _object_entry, _object_value, _parse_provider_response
from ..config import RpcEndpointConfig
from ..types import RequestOptions
from ._encoding import _local_invalid
from ._route import _LocalCapability
from ._source_swap import _config_value
from ._types import LocalRuntime


def _rpc_endpoint(
    runtime: LocalRuntime,
    route: _LocalCapability,
) -> RpcEndpointConfig:
    config = runtime.local_build
    key = "ethereum_rpc" if route.source_chain_id == ETHEREUM_CHAIN_ID else "solana_rpc"
    camel = "ethereumRpc" if route.source_chain_id == ETHEREUM_CHAIN_ID else "solanaRpc"
    value = _config_value(config, key, camel)
    if value is _MISSING or value is None:
        _fail(BridgeErrorCode.LOCAL_RPC_REQUIRED)
    if isinstance(value, RpcEndpointConfig):
        return value
    if not isinstance(value, Mapping):
        _local_invalid()
    source = cast(Mapping[str, object], value)
    if any(key_value not in {"http_url", "httpUrl", "headers"} for key_value in source):
        _local_invalid()
    http_url = _config_value(source, "http_url", "httpUrl")
    if http_url is _MISSING:
        _local_invalid()
    headers = source.get("headers", {})
    if not isinstance(headers, Mapping):
        _local_invalid()
    try:
        return RpcEndpointConfig(
            http_url=cast(str, http_url),
            headers=cast(Mapping[str, str], headers),
        )
    except Exception:
        _local_invalid()


def _check_status(status: int) -> None:
    if not 200 <= status < 300:
        _fail(BridgeErrorCode.SOURCE_RPC_TRANSPORT)


async def _rpc_call(
    runtime: LocalRuntime,
    endpoint: RpcEndpointConfig,
    method: str,
    params: object,
    options: RequestOptions,
) -> object:
    body = json.dumps(
        {"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
        ensure_ascii=False,
        separators=(",", ":"),
    )
    headers = dict(endpoint.headers)
    headers["accept"] = "application/json"
    headers["content-type"] = "application/json"
    request = _build_request("POST", endpoint.http_url, headers, body)
    if request is None:
        _fail(BridgeErrorCode.SOURCE_RPC_TRANSPORT)
    text = await _exchange(
        runtime.http_client,
        request,
        runtime.timeout,
        options,
        _check_status,
        transport=BridgeErrorCode.SOURCE_RPC_TRANSPORT,
        invalid=BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE,
    )
    parse_failed = False
    try:
        root = _parse_provider_response(text)
    except BridgeError:
        parse_failed = True
    if parse_failed:
        _fail(BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE)
    if root.object_entries is None or not isinstance(root.value, Mapping):
        _fail(BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE)
    jsonrpc = _object_value(root, "jsonrpc")
    response_id = _object_value(root, "id")
    if jsonrpc != "2.0" or type(response_id) is not int or response_id != 1:
        _fail(BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE)
    if _object_entry(root, "error") is not None or _object_entry(root, "result") is None:
        _fail(BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE)
    return _object_value(root, "result")
