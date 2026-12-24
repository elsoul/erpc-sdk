"""Async HTTP transports with explicit timeout, cancellation, and redaction."""

from __future__ import annotations

import itertools
from collections.abc import Iterable, Iterator, Mapping, Sequence
from typing import TypeGuard, TypeVar, cast
from urllib.parse import urlsplit, urlunsplit

import httpx

from ._batch import _value_or_error, _values_or_raise
from ._http_request import (
    _direct_request,
    _hosted_request,
    _request_headers,
    _response_json,
    _send_once,
)
from .config import _checked_headers, endpoint_with_path, hosted_redactions
from .config._endpoints import _without_userinfo
from .errors import ErpcAbortedError as ErpcAbortedError
from .errors import ErpcConfigError as ErpcConfigError
from .errors import (
    ErpcError,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    ErpcNotConfiguredError,
    redact_text,
    redact_value,
)
from .errors import ErpcTimeoutError as ErpcTimeoutError
from .errors import ErpcTransportError as ErpcTransportError
from .types import (
    DEFAULT_REQUEST_OPTIONS,
    JsonRpcId,
    JsonRpcParams,
    JsonValue,
    RequestOptions,
    RpcBatchCall,
)

# Not used here any more. It stays because callers can import it from this module.
T = TypeVar("T")
QueryValue = bool | float | int | Sequence[str] | str | None


def _valid_id(value: object) -> TypeGuard[JsonRpcId]:
    return (isinstance(value, int) and not isinstance(value, bool)) or isinstance(value, str)


class HttpJsonRpcTransport:
    """Credential-safe transport for intact JSON-RPC requests and batches."""

    def __init__(
        self,
        *,
        api_key: str | None,
        endpoint: str,
        headers: Mapping[str, str],
        timeout: float,
        client: httpx.AsyncClient,
        max_batch_size: int = 256,
        direct: bool = False,
        redactions: Iterable[str] = (),
        evm_path: str | None = None,
    ) -> None:
        self._api_key = api_key
        self._endpoint = endpoint
        # Avalanche: the C-Chain path below `endpoint`. A native method, which
        # has a dot in its name, is sent to `endpoint` itself.
        self._evm_endpoint = (
            endpoint if evm_path is None else endpoint_with_path(endpoint, evm_path)
        )
        # The headers of a direct target are checked with its settings.
        self._headers = dict(headers) if direct else _checked_headers(headers, "HTTP")
        self._timeout = timeout
        self._client = client
        self._max_batch_size = max_batch_size
        self._direct = direct
        # A direct target passes its own; a hosted one hides what the SDK sends.
        self._redactions = (
            tuple(redactions) if direct else hosted_redactions(api_key, headers, endpoint)
        )
        self._ids = itertools.count(1)

    @property
    def endpoint(self) -> str:
        """Return the public endpoint without credentials."""
        url = _without_userinfo(self._endpoint)
        return strip_url_query(url) if self._direct else url

    @property
    def max_batch_size(self) -> int:
        return self._max_batch_size

    def _id(self) -> int:
        return next(self._ids)

    async def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        request_id = self._id()
        body: dict[str, object] = {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": method,
        }
        if params is not None:
            body["params"] = params
        endpoint = self._endpoint if "." in method else self._evm_endpoint
        response = await self._post(endpoint, body, options)
        return self._unwrap(response, request_id)

    async def batch(
        self,
        calls: Sequence[RpcBatchCall],
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> list[JsonValue]:
        return _values_or_raise(await self._batch_results(calls, options))

    async def _batch_results(
        self, calls: Sequence[RpcBatchCall], options: RequestOptions
    ) -> Iterator[JsonValue | ErpcError]:
        """Send one batch and give the result of each call, in the order of the calls.

        The iterator raises when the answer as a whole is wrong.
        """
        if not calls:
            return iter(())
        if len(calls) > self._max_batch_size:
            raise ErpcInvalidResponseError(
                f"A batch may contain at most {self._max_batch_size} calls"
            )
        requests: list[dict[str, object]] = []
        for call in calls:
            item: dict[str, object] = {
                "jsonrpc": "2.0",
                "id": self._id(),
                "method": call["method"],
            }
            if "params" in call:
                item["params"] = call["params"]
            requests.append(item)
        return self._read_batch(requests, await self._post(self._evm_endpoint, requests, options))

    def _read_batch(
        self, requests: Sequence[Mapping[str, object]], response: object
    ) -> Iterator[JsonValue | ErpcError]:
        if not isinstance(response, list):
            if isinstance(response, dict) and isinstance(response.get("error"), dict):
                self._raise_rpc(cast(dict[str, object], response["error"]))
            raise ErpcInvalidResponseError("ERPC returned a non-array batch response")
        by_id: dict[JsonRpcId, object] = {}
        for response_item in response:
            if not isinstance(response_item, dict) or not _valid_id(response_item.get("id")):
                raise ErpcInvalidResponseError("ERPC returned an invalid batch item")
            item_id = cast(JsonRpcId, response_item["id"])
            if item_id in by_id:
                raise ErpcInvalidResponseError("ERPC returned a duplicate batch id")
            by_id[item_id] = response_item
        for request in requests:
            request_id = cast(JsonRpcId, request["id"])
            response_item = by_id.pop(request_id, None)
            if response_item is None:
                yield ErpcInvalidResponseError(f"ERPC omitted batch response id {request_id}")
            else:
                yield _value_or_error(self._unwrap, response_item, request_id)
        if by_id:
            raise ErpcInvalidResponseError("ERPC returned an unexpected batch response id")

    async def _post(self, endpoint: str, body: object, options: RequestOptions) -> object:
        if self._direct:
            headers = _request_headers(self._headers, owner="direct endpoint")
            request = _direct_request(endpoint, headers, body)
        elif self._api_key is None:
            raise ErpcNotConfiguredError("rpc")
        else:
            request = _hosted_request(
                self._client,
                "POST",
                endpoint,
                params={"api-key": self._api_key},
                headers=self._headers,
                own={"content-type": "application/json"},
                json=body,
            )
        return _response_json(
            await _send_once(
                self._client,
                request,
                self._timeout,
                options,
                redactions=self._redactions,
                direct=self._direct,
                rpc_key=not self._direct,
            )
        )

    def _unwrap(self, response: object, expected_id: JsonRpcId) -> JsonValue:
        if not isinstance(response, dict) or response.get("id") != expected_id:
            raise ErpcInvalidResponseError("ERPC returned an unexpected response id")
        error = response.get("error")
        if error is not None:
            if not isinstance(error, dict):
                raise ErpcInvalidResponseError("ERPC returned an invalid RPC error")
            self._raise_rpc(cast(dict[str, object], error))
        if "result" not in response:
            raise ErpcInvalidResponseError("ERPC returned an invalid response")
        return cast(JsonValue, response["result"])

    def _raise_rpc(self, error: dict[str, object]) -> None:
        code = error.get("code")
        message = error.get("message")
        if not isinstance(code, int) or isinstance(code, bool) or not isinstance(message, str):
            raise ErpcInvalidResponseError("ERPC returned an invalid RPC error")
        data = error.get("data")
        raise ErpcJsonRpcError(
            code,
            redact_text(message, self._redactions),
            redact_value(data, self._redactions) if data is not None else None,
        )


class UnavailableHttpJsonRpcTransport(HttpJsonRpcTransport):
    """A local transport target for an unconfigured RPC namespace."""

    def __init__(self, namespace: str) -> None:
        self._namespace = namespace
        self._max_batch_size = 256

    @property
    def endpoint(self) -> str:
        return ""

    @property
    def max_batch_size(self) -> int:
        return self._max_batch_size

    async def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        del method, params, options
        raise ErpcNotConfiguredError(self._namespace)

    async def _batch_results(
        self, calls: Sequence[RpcBatchCall], options: RequestOptions
    ) -> Iterator[JsonValue | ErpcError]:
        del options
        if not calls:
            return iter(())
        if len(calls) > self._max_batch_size:
            raise ErpcInvalidResponseError(
                f"A batch may contain at most {self._max_batch_size} calls"
            )
        raise ErpcNotConfiguredError(self._namespace)


class RestTransport:
    """Bearer-authenticated async JSON and SSE transport."""

    def __init__(
        self,
        *,
        credential: str,
        endpoint: str,
        headers: Mapping[str, str],
        timeout: float,
        client: httpx.AsyncClient,
    ) -> None:
        self._credential = credential
        self._endpoint = endpoint
        self._headers = _checked_headers(headers, "HTTP")
        self._timeout = timeout
        self._client = client
        self._redactions = hosted_redactions(credential, headers, endpoint)

    @property
    def endpoint(self) -> str:
        return _without_userinfo(self._endpoint)

    def url(self, path: str) -> str:
        return endpoint_with_path(self._endpoint, path)

    @staticmethod
    def query(query: Mapping[str, QueryValue] | None) -> httpx.QueryParams:
        result = httpx.QueryParams()
        for key, value in (query or {}).items():
            if value is None:
                continue
            if isinstance(value, Sequence) and not isinstance(value, str):
                for item in value:
                    result = result.add(key, item)
            elif isinstance(value, bool):
                result = result.add(key, str(value).lower())
            else:
                result = result.add(key, str(value))
        return result

    async def get(
        self,
        path: str,
        query: Mapping[str, QueryValue] | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        request = _hosted_request(
            self._client,
            "GET",
            self.url(path),
            params=self.query(query),
            headers=self._headers,
            own={"authorization": f"Bearer {self._credential}", "accept": "application/json"},
        )
        response = await _send_once(
            self._client,
            request,
            self._timeout,
            options,
            redactions=self._redactions,
        )
        return cast(JsonValue, _response_json(response))


class UnavailableRestTransport(RestTransport):
    """A local transport target for an unconfigured REST namespace."""

    def __init__(self, namespace: str) -> None:
        self._namespace = namespace

    @property
    def endpoint(self) -> str:
        return ""

    def url(self, path: str) -> str:
        del path
        return ""

    async def get(
        self,
        path: str,
        query: Mapping[str, QueryValue] | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        del path, query, options
        raise ErpcNotConfiguredError(self._namespace)


def strip_url_query(url: str) -> str:
    """Return a URL safe for public display."""
    parsed = urlsplit(_without_userinfo(url))
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))
