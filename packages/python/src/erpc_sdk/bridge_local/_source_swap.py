"""Ask the provider for the swap on the source chain."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Literal, cast
from urllib.parse import urlencode, urlsplit, urlunsplit

from ..bridge._errors import BridgeErrorCode, _fail
from ..bridge._http import _build_request, _exchange
from ..bridge._strict_json import _MISSING, _JsonNode, _parse_provider_response
from ..types import RequestOptions
from ._encoding import _local_invalid
from ._types import SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT, LocalRuntime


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


def _check_status(status: int) -> None:
    if not 200 <= status < 300:
        _fail(BridgeErrorCode.PROVIDER_HTTP)


async def _fetch_source_swap(
    runtime: LocalRuntime,
    url: str,
    options: RequestOptions,
) -> tuple[str, _JsonNode, Mapping[str, object]]:
    request = _build_request("GET", url, {}, {"accept": "application/json"})
    if request is None:
        _local_invalid()
    text = await _exchange(
        runtime.http_client, request, runtime.timeout, options, _check_status
    )
    root = _parse_provider_response(text)
    if root.object_entries is None or not isinstance(root.value, Mapping):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    return text, root, cast(Mapping[str, object], root.value)
