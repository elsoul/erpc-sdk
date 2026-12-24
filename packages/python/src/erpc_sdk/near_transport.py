"""Private, lossless JSON-RPC transport for the NEAR client."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import suppress
from decimal import Decimal, InvalidOperation
from typing import TypeAlias, TypeVar, cast

import httpx

from ._batch import _values_or_raise
from ._exact_json import parse_exact_json
from ._http_post import _JsonRpcServiceTransport, _validate_http_url, _with_api_key
from ._service_rpc import Argument, PendingBatchableRequest, send_batch, service_params
from ._service_rpc import PendingServiceRequest as PendingServiceRequest
from .config import RpcEndpointConfig, hosted_redactions
from .config import direct_endpoint_redactions as direct_endpoint_redactions
from .errors import ErpcConfigError as ErpcConfigError
from .errors import (
    ErpcError,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    redact_text,
    redact_value,
)
from .errors import ErpcNotConfiguredError as ErpcNotConfiguredError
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


class NearHttpTransport(_JsonRpcServiceTransport):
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
        super().__init__(
            api_key=api_key,
            timeout=timeout,
            http_client=http_client,
            namespace=namespace,
            max_batch_size=max_batch_size,
        )
        if direct_endpoint is not None:
            self._use_direct(direct_endpoint, headers, namespace)
        elif self._api_key is not None:
            root = _validate_http_url(endpoint or "https://near.erpc.global/")
            target = _with_api_key(root, self._api_key)
            self._use(
                target,
                headers or {},
                hosted_redactions(self._api_key, headers or {}, target),
                rpc_key=True,
            )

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
        return _values_or_raise(await self._batch_results(calls, options, settled=False))

    async def _batch_results(
        self, calls: Sequence[RpcBatchCall], options: RequestOptions, *, settled: bool
    ) -> Iterator[object | ErpcError]:
        self._ensure_configured()
        return await send_batch(
            calls,
            limit=self._max_batch_size,
            next_id=self._id,
            post=lambda requests: self._post(requests, options),
            id_matches=_response_id_matches,
            raise_error=self._raise_error,
            unwrap=self._unwrap_json if settled else self._unwrap,
            settled=settled,
        )

    async def _post(self, body: object, options: RequestOptions) -> object:
        return parse_exact_json(await self._post_text(body, options), _NearIntegerToken)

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
            as_near_json(redact_value(data, self._redactions)) if data is not None else None,
        )

    def _unwrap(self, response: object, expected_id: int) -> object:
        if not isinstance(response, dict) or not _response_id_matches(response, expected_id):
            raise ErpcInvalidResponseError("ERPC returned an unexpected response id")
        self._raise_error(response)
        if "result" not in response:
            raise ErpcInvalidResponseError()
        return response["result"]

    def _unwrap_json(self, response: object, expected_id: int) -> NearJsonValue:
        return as_near_json(self._unwrap(response, expected_id))


def _read_nested(read: Callable[[object], T], value: object) -> T:
    """Read a result with a function that calls itself for each level of it."""
    with suppress(RecursionError):
        return read(value)
    raise ErpcInvalidResponseError("ERPC returned malformed JSON")


def _plain_json(value: object) -> NearJsonValue:
    if isinstance(value, _NearIntegerToken):
        return _ordinary_integer_token(value)
    if isinstance(value, list):
        return [_plain_json(item) for item in value]
    if isinstance(value, dict):
        return {key: _plain_json(item) for key, item in value.items()}
    return cast(NearJsonValue, value)


def as_near_json(value: object) -> NearJsonValue:
    """Turn a parsed result into plain lists and dictionaries with exact numbers."""
    return _read_nested(_plain_json, value)


class NearPendingRequest(PendingBatchableRequest[T]):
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
        return self._pending(method, params, decoder)

    def _pending(
        self,
        method: str,
        params: Sequence[object] | Mapping[str, object],
        decoder: Callable[[object], T],
    ) -> NearPendingRequest[T]:
        async def execute(options: RequestOptions) -> T:
            return decoder(await self._transport.request(method, params, options))

        pending = NearPendingRequest(execute)
        pending._calls = ({"method": method},)
        return pending


__all__ = ["NearHttpTransport"]
