"""One bounded read from the source chain's RPC endpoint."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Mapping
from contextlib import suppress
from typing import cast

import httpx

from .._log_privacy import private_logs
from ..bridge._errors import BridgeError, BridgeErrorCode, _fail
from ..bridge._http import _await_provider
from ..bridge._request import ETHEREUM_CHAIN_ID
from ..bridge._strict_json import _MISSING, _object_entry, _object_value, _parse_provider_response
from ..config import RpcEndpointConfig
from ..types import RequestOptions
from ._encoding import _local_invalid
from ._route import _LocalCapability
from ._source_swap import _config_value
from ._types import MAX_RESPONSE_BYTES, LocalRuntime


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


async def _read_rpc_body(response: httpx.Response) -> str:
    chunks = bytearray()
    read_failed = False
    try:
        async for chunk in response.aiter_bytes():
            if len(chunks) + len(chunk) > MAX_RESPONSE_BYTES:
                _fail(BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE)
            chunks.extend(chunk)
    except BridgeError:
        raise
    except Exception:
        read_failed = True
    if read_failed:
        _fail(BridgeErrorCode.SOURCE_RPC_TRANSPORT)
    decode_failed = False
    try:
        return bytes(chunks).decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        decode_failed = True
    if decode_failed:
        _fail(BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE)
    return ""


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
    try:
        request = httpx.Request(
            "POST",
            endpoint.http_url,
            headers=headers,
            content=body.encode("utf-8"),
        )
    except (TypeError, UnicodeError, ValueError, httpx.InvalidURL):
        _fail(BridgeErrorCode.SOURCE_RPC_TRANSPORT)

    @private_logs
    async def request_and_read() -> str:
        response: httpx.Response | None = None
        try:
            response = await runtime.http_client.send(
                request,
                auth=None,
                follow_redirects=False,
                stream=True,
            )
            if not 200 <= response.status_code < 300:
                _fail(BridgeErrorCode.SOURCE_RPC_TRANSPORT)
            return await _read_rpc_body(response)
        finally:
            if response is not None:
                with suppress(Exception):
                    await response.aclose()

    text: str | None = None
    failure_code: BridgeErrorCode | None = None
    failure_status: int | None = None
    try:
        task = asyncio.create_task(request_and_read())
        text = await _await_provider(task, runtime.timeout, options)
    except BridgeError as error:
        failure_code = error.code
        failure_status = error.status
    except asyncio.CancelledError:
        if options.cancel_event is not None and options.cancel_event.is_set():
            failure_code = BridgeErrorCode.ABORTED
        else:
            raise
    except httpx.HTTPError:
        failure_code = BridgeErrorCode.SOURCE_RPC_TRANSPORT
    except Exception:
        failure_code = BridgeErrorCode.SOURCE_RPC_TRANSPORT
    if failure_code is not None:
        _fail(failure_code, failure_status)
    assert text is not None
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
