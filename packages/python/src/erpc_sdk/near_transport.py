"""Private, lossless JSON-RPC transport for the NEAR client."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from decimal import Decimal, InvalidOperation
from typing import TypeAlias, TypeVar, cast
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx

from ._exact_json import encode_exact_json, parse_exact_json
from ._service_rpc import Argument, PendingServiceRequest, send_batch, service_params
from .bitcoin_transport import _origin_root, _post_once, _validate_http_url
from .config import RpcEndpointConfig, direct_endpoint_redactions, hosted_redactions
from .errors import (
    ErpcConfigError,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    ErpcNotConfiguredError,
    redact_text,
)
from .near_references import NEAR_SELECTORS
from .types import DEFAULT_REQUEST_OPTIONS, RequestOptions, RpcBatchCall

T = TypeVar("T")

NearJsonValue: TypeAlias = (
    None | bool | int | Decimal | str | list["NearJsonValue"] | dict[str, "NearJsonValue"]
)

_SAFE_ERROR_INTEGER = 9_007_199_254_740_991


class _NearIntegerToken:
    __slots__ = ("raw",)

    def __init__(self, raw: str) -> None:
        self.raw = raw


def _ordinary_integer_token(token: _NearIntegerToken) -> int:
    value: int | None = None
    failed = False
    try:
        value = int(token.raw)
    except (OverflowError, ValueError):
        failed = True
    if failed:
        raise ErpcInvalidResponseError()
    assert value is not None
    return value


def _set_api_key(value: str, api_key: str) -> str:
    parsed = urlsplit(value)
    pairs = [
        (name, item)
        for name, item in parse_qsl(parsed.query, keep_blank_values=True)
        if name.lower() != "api-key"
    ]
    pairs.append(("api-key", api_key))
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urlencode(pairs), ""))


def _request_headers(headers: Mapping[str, str]) -> httpx.Headers:
    try:
        result = httpx.Headers(dict(headers))
    except (TypeError, UnicodeError, ValueError):
        raise ErpcConfigError("HTTP headers must contain valid HTTP values") from None
    result["accept"] = "application/json"
    result["content-type"] = "application/json"
    return result


def _numeric_id_matches(value: object, expected: int) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return value == expected
    if isinstance(value, _NearIntegerToken):
        return value.raw == str(expected) or (expected == 0 and value.raw == "-0")
    if not isinstance(value, Decimal) or not value.is_finite():
        return False
    try:
        return value == Decimal(expected)
    except (InvalidOperation, OverflowError, ValueError):
        return False


def _response_id_matches(response: object, expected: int) -> bool:
    if not isinstance(response, dict):
        raise ErpcInvalidResponseError()
    return _numeric_id_matches(response.get("id"), expected)


def _integer_error_code(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        result = value
    elif isinstance(value, _NearIntegerToken):
        raw = value.raw
        digits = raw[1:] if raw.startswith("-") else raw
        bound = str(_SAFE_ERROR_INTEGER)
        if len(digits) > len(bound) or (len(digits) == len(bound) and digits > bound):
            return None
        try:
            result = int(raw)
        except (OverflowError, ValueError):
            return None
    elif isinstance(value, Decimal) and value.is_finite():
        try:
            lower = Decimal(-_SAFE_ERROR_INTEGER)
            upper = Decimal(_SAFE_ERROR_INTEGER)
            if value < lower or value > upper:
                return None
            if value != value.to_integral_value():
                return None
            result = int(value)
        except (InvalidOperation, OverflowError, ValueError):
            return None
    else:
        return None
    if abs(result) > _SAFE_ERROR_INTEGER:
        return None
    return result


def _redact_near_value(value: object, redactions: tuple[str, ...], depth: int = 0) -> object:
    if depth >= 32:
        return "[REDACTED]"
    if isinstance(value, str):
        return redact_text(value, redactions)
    if isinstance(value, _NearIntegerToken):
        return _ordinary_integer_token(value)
    if isinstance(value, list):
        return [_redact_near_value(item, redactions, depth + 1) for item in value]
    if isinstance(value, tuple):
        return tuple(_redact_near_value(item, redactions, depth + 1) for item in value)
    if isinstance(value, dict):
        return {
            redact_text(key, redactions) if isinstance(key, str) else key: _redact_near_value(
                item, redactions, depth + 1
            )
            for key, item in value.items()
        }
    return value


class NearHttpTransport:
    """One-attempt exact JSON transport."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        endpoint: str | None = None,
        direct_endpoint: RpcEndpointConfig | str | None = None,
        headers: Mapping[str, str] | None = None,
        timeout: float = 30.0,
        http_client: httpx.AsyncClient | None = None,
        namespace: str = "near.rpc",
        max_batch_size: int = 100,
    ) -> None:
        self._max_batch_size = max_batch_size
        self._api_key = api_key.strip() if isinstance(api_key, str) and api_key.strip() else None
        self._timeout = float(timeout)
        if self._timeout <= 0:
            raise ErpcConfigError("timeout must be positive")
        self._namespace = namespace
        self._http_client = http_client or httpx.AsyncClient(timeout=None, follow_redirects=False)
        self._owns_http_client = http_client is None
        self._next_id = 1
        self._direct = direct_endpoint is not None
        self._redactions: tuple[str, ...] = ()

        if direct_endpoint is not None:
            config = (
                direct_endpoint
                if isinstance(direct_endpoint, RpcEndpointConfig)
                else RpcEndpointConfig(direct_endpoint, headers=headers or {})
            )
            if config.websocket_url is not None:
                raise ErpcConfigError(f"{namespace} does not support WebSocket URLs")
            self._target = _validate_http_url(config.http_url, direct=True)
            self._headers = dict(config.headers)
            self._redactions = direct_endpoint_redactions(config)
            self._available = True
        elif self._api_key is not None:
            self._target = _set_api_key(
                _validate_http_url(endpoint or "https://near.erpc.global/", direct=False),
                self._api_key,
            )
            self._headers = dict(headers or {})
            self._redactions = hosted_redactions(self._api_key, headers or {}, self._target)
            self._available = True
        else:
            self._target = ""
            self._headers = {}
            self._available = False
        self._request_headers = (
            _request_headers(self._headers) if self._available else httpx.Headers()
        )

    @property
    def endpoint(self) -> str:
        return _origin_root(self._target) if self._available else ""

    async def request(
        self,
        method: str,
        params: object | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> object:
        self._ensure_configured()
        request_id = self._id()
        body: dict[str, object] = {"jsonrpc": "2.0", "id": request_id, "method": method}
        if params is not None:
            body["params"] = params
        return self._unwrap(await self._post(body, options), request_id)

    async def batch(
        self,
        calls: Sequence[RpcBatchCall],
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> list[object]:
        self._ensure_configured()
        return await send_batch(
            calls,
            limit=self._max_batch_size,
            next_id=self._id,
            post=lambda requests: self._post(requests, options),
            id_matches=_response_id_matches,
            raise_error=self._raise_error,
            unwrap=self._unwrap,
        )

    def _ensure_configured(self) -> None:
        if not self._available:
            raise ErpcNotConfiguredError(self._namespace)

    def _id(self) -> int:
        request_id = self._next_id
        self._next_id = 1 if request_id >= 2_147_483_647 else request_id + 1
        return request_id

    async def _post(self, body: object, options: RequestOptions) -> object:
        text = await _post_once(
            self._http_client,
            self._target,
            self._request_headers,
            encode_exact_json(body),
            self._timeout,
            options,
            self._redactions,
        )
        return parse_exact_json(text, _NearIntegerToken)

    def _raise_error(self, response: object) -> None:
        """Raise the JSON-RPC error of a response that carries one."""
        error = response.get("error") if isinstance(response, dict) else None
        if error is None:
            return
        if not isinstance(error, dict):
            raise ErpcInvalidResponseError()
        code = _integer_error_code(error.get("code"))
        message = error.get("message")
        if code is None or not isinstance(message, str):
            raise ErpcInvalidResponseError()
        data = error.get("data")
        raise ErpcJsonRpcError(
            code,
            redact_text(message, self._redactions),
            _redact_near_value(data, self._redactions) if data is not None else None,
        )

    def _unwrap(self, response: object, expected_id: int) -> object:
        if not isinstance(response, dict) or not _response_id_matches(response, expected_id):
            raise ErpcInvalidResponseError("ERPC returned an unexpected response id")
        self._raise_error(response)
        if "result" not in response:
            raise ErpcInvalidResponseError()
        return response["result"]

    async def close(self) -> None:
        if self._owns_http_client:
            await self._http_client.aclose()


def as_near_json(value: object) -> NearJsonValue:
    """Turn a parsed result into plain lists and dictionaries with exact numbers."""
    if isinstance(value, _NearIntegerToken):
        return _ordinary_integer_token(value)
    if isinstance(value, list):
        return [as_near_json(item) for item in value]
    if isinstance(value, dict):
        return {key: as_near_json(item) for key, item in value.items()}
    return cast(NearJsonValue, value)


class NearPendingRequest(PendingServiceRequest[T]):
    """An inert NEAR request; network I/O begins only when ``send`` is awaited."""

    __slots__ = ()


class NearServiceMethods:
    """Base of the generated NEAR methods."""

    __slots__ = ("_transport",)

    def __init__(self, transport: NearHttpTransport) -> None:
        self._transport = transport

    @property
    def endpoint(self) -> str:
        return self._transport.endpoint

    def _call(
        self,
        method: str,
        decoder: Callable[[object], T],
        arguments: Sequence[Argument] = (),
        *,
        named: bool = False,
        fixed: Mapping[str, str] | None = None,
    ) -> NearPendingRequest[T]:
        params = service_params(arguments, named=named, fixed=fixed, selectors=NEAR_SELECTORS)

        async def execute(options: RequestOptions) -> T:
            return decoder(await self._transport.request(method, params, options))

        return NearPendingRequest(execute)


__all__ = ["NearHttpTransport"]
