"""Ask the provider for the swap on the source chain."""

from __future__ import annotations

import asyncio
import math
from collections.abc import Mapping, Sequence
from contextlib import suppress
from typing import Literal, cast
from urllib.parse import urlencode, urlsplit, urlunsplit

import httpx

from .._log_privacy import private_logs
from ..bridge._errors import BridgeError, BridgeErrorCode, _fail
from ..bridge._http import _await_provider
from ..bridge._strict_json import _MISSING, _JsonNode, _parse_provider_response
from ..types import RequestOptions
from ._encoding import _local_invalid
from ._types import (
    MAX_RESPONSE_BYTES,
    SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT,
    LocalRuntime,
    _LocalTransportError,
    _LocalValidationError,
    _SourceResponseInvalidError,
)


def _config_value(config: Mapping[str, object] | None, *names: str) -> object:
    if config is None:
        return _MISSING
    for name in names:
        if name in config:
            return config[name]
    return _MISSING


def _source_endpoint(config: Mapping[str, object] | None) -> str:
    value = _config_value(config, "source_swap_endpoint", "sourceSwapEndpoint")
    source = SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT if value is _MISSING else value
    if not isinstance(source, str) or not source or source.strip() != source:
        _local_invalid()
    try:
        parsed = urlsplit(source)
        port = parsed.port
    except ValueError:
        _local_invalid()
    hostname = parsed.hostname
    scheme = parsed.scheme.lower()
    if (
        not parsed.scheme
        or not parsed.netloc
        or not hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or (
            scheme != "https"
            and not (
                scheme == "http"
                and hostname.lower() in {"localhost", "127.0.0.1", "::1"}
            )
        )
        or (port is not None and not 0 <= port <= 65535)
    ):
        _local_invalid()
    return urlunsplit((scheme, parsed.netloc, parsed.path.rstrip("/") or "/", "", ""))


def _js_string(value: object) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        if not math.isfinite(value):
            _local_invalid()
        if value.is_integer():
            return str(int(value))
        return repr(value)
    return str(value)


def _source_swap_url(
    endpoint: str,
    chain: Literal["evm", "solana"],
    params: Sequence[tuple[str, object]],
) -> str:
    parsed = urlsplit(endpoint)
    path = f"{parsed.path.rstrip('/')}/get-swap/{chain}".replace("//", "/")
    query = urlencode([(key, _js_string(value)) for key, value in params])
    return urlunsplit((parsed.scheme, parsed.netloc, path, query, ""))


async def _read_local_response_body(response: httpx.Response) -> str:
    chunks = bytearray()
    read_failed = False
    try:
        async for chunk in response.aiter_bytes():
            if len(chunks) + len(chunk) > MAX_RESPONSE_BYTES:
                raise _SourceResponseInvalidError
            chunks.extend(chunk)
    except _SourceResponseInvalidError:
        raise
    except Exception:
        read_failed = True
    if read_failed:
        _fail(BridgeErrorCode.PROVIDER_TRANSPORT)
    decode_failed = False
    try:
        return bytes(chunks).decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        decode_failed = True
    if decode_failed:
        raise _SourceResponseInvalidError
    return ""


async def _fetch_source_swap(
    runtime: LocalRuntime,
    url: str,
    options: RequestOptions,
) -> tuple[str, _JsonNode, Mapping[str, object]]:
    try:
        request = httpx.Request("GET", url, headers={"accept": "application/json"})
    except (TypeError, UnicodeError, ValueError, httpx.InvalidURL):
        _local_invalid()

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
                _fail(BridgeErrorCode.PROVIDER_HTTP)
            return await _read_local_response_body(response)
        finally:
            if response is not None:
                with suppress(Exception):
                    await response.aclose()

    result: tuple[str, _JsonNode, Mapping[str, object]] | None = None
    failure_code: BridgeErrorCode | None = None
    failure_status: int | None = None
    try:
        task = asyncio.create_task(request_and_read())
        text = await _await_provider(task, runtime.timeout, options)
        parse_failed = False
        try:
            root = _parse_provider_response(text)
        except BridgeError:
            parse_failed = True
        if parse_failed:
            _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
        if root.object_entries is None or not isinstance(root.value, Mapping):
            _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
        raw = cast(Mapping[str, object], root.value)
        result = (text, root, raw)
    except BridgeError as error:
        failure_code = error.code
        failure_status = error.status
    except _SourceResponseInvalidError:
        failure_code = BridgeErrorCode.PROVIDER_INVALID_RESPONSE
    except _LocalTransportError:
        failure_code = BridgeErrorCode.PROVIDER_TRANSPORT
    except _LocalValidationError:
        failure_code = BridgeErrorCode.LOCAL_PLAN_INVALID
    except httpx.HTTPError:
        failure_code = BridgeErrorCode.PROVIDER_TRANSPORT
    except asyncio.CancelledError:
        if options.cancel_event is not None and options.cancel_event.is_set():
            failure_code = BridgeErrorCode.ABORTED
        else:
            raise
    except Exception:
        failure_code = BridgeErrorCode.PROVIDER_TRANSPORT
    if failure_code is not None:
        _fail(failure_code, failure_status)
    assert result is not None
    return result
