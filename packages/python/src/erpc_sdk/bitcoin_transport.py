"""Dedicated streamed HTTP transport for the Bitcoin client."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, TypeVar, cast
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx

from ._exact_json import encode_exact_json
from ._http_post import _append_path, _origin_root, _post_once, _validate_http_url
from ._service_rpc import Argument, PendingServiceRequest, send_batch, service_params
from .bitcoin_codec import (
    BitcoinJsonValue,
    BitcoinResultProjector,
    bitcoin_response_id_matches,
    parse_bitcoin_response,
    raise_bitcoin_rpc_error,
    unwrap_bitcoin_response,
)
from .config import RpcEndpointConfig, direct_endpoint_redactions, hosted_redactions
from .errors import ErpcConfigError, ErpcNotConfiguredError
from .types import DEFAULT_REQUEST_OPTIONS, JsonRpcParams, RequestOptions, RpcBatchCall

T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class BitcoinTransportFacts:
    """Immutable selected facts from the accepted A contract."""

    hosted_target: str
    method_names: tuple[str, ...]
    public_methods: tuple[tuple[str, str], ...]

    def wire_method(self, public_name: str) -> str:
        for candidate, wire_name in self.public_methods:
            if candidate == public_name:
                return wire_name
        raise ErpcConfigError("Bitcoin public method is absent from the accepted contract")


def _invalid_facts() -> ErpcConfigError:
    return ErpcConfigError("Bitcoin contract facts are unavailable")


def bitcoin_transport_facts(contract: Mapping[str, object]) -> BitcoinTransportFacts:
    """Select Bitcoin's hosted target and the methods the contract names one by one."""

    try:
        client_contracts = contract["clientContracts"]
        method_sets = contract["methodSets"]
        if not isinstance(client_contracts, list) or not isinstance(method_sets, list):
            raise _invalid_facts()
        client = next(
            item
            for item in client_contracts
            if isinstance(item, dict) and item.get("clientContractId") == "client-bitcoin-rpc"
        )
        modes = client["endpointModes"]
        method_set_id = client["methodSetId"]
        if not isinstance(modes, list) or not isinstance(method_set_id, str):
            raise _invalid_facts()
        hosted = next(
            item for item in modes if isinstance(item, dict) and item.get("mode") == "hosted"
        )
        target = hosted.get("defaultTarget")
        by_id = {item["methodSetId"]: item for item in method_sets if isinstance(item, dict)}
        method_set = by_id[method_set_id]
        capabilities = [
            capability
            for member in method_set.get("memberMethodSetIds", [method_set_id])
            for capability in by_id[member].get("capabilities", [])
        ]
        if not isinstance(target, str):
            raise _invalid_facts()
        selected: list[tuple[str, str]] = []
        for capability in capabilities:
            if not isinstance(capability, dict):
                raise _invalid_facts()
            wire_name = capability.get("wireOperation")
            public_names = capability.get("publicNames")
            public_name = public_names.get("python") if isinstance(public_names, dict) else None
            if not isinstance(wire_name, str) or not isinstance(public_name, str):
                raise _invalid_facts()
            selected.append((public_name, wire_name))
        methods = tuple(wire_name for _, wire_name in selected)
    except (KeyError, StopIteration, TypeError):
        raise _invalid_facts() from None
    if not methods or len(methods) != len(capabilities):
        raise _invalid_facts()
    return BitcoinTransportFacts(target, methods, tuple(selected))


def _remove_query_key(value: str, key: str) -> str:
    parsed = urlsplit(value)
    query = [
        (name, item)
        for name, item in parse_qsl(parsed.query, keep_blank_values=True)
        if name.lower() != key.lower()
    ]
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urlencode(query), ""))


def _request_headers(
    *,
    direct: bool,
    headers: Mapping[str, str],
    api_key: str | None,
) -> httpx.Headers:
    values: dict[str, str] = {}
    if direct:
        values.update(headers)
    else:
        values.update(
            (name, value) for name, value in headers.items() if name.lower() != "authorization"
        )
        if api_key is None:
            raise ErpcNotConfiguredError("bitcoin.rpc")
        values["authorization"] = f"Bearer {api_key}"
    construction_error: ErpcConfigError | None = None
    try:
        result = httpx.Headers(values)
    except (TypeError, UnicodeError, ValueError):
        construction_error = ErpcConfigError("HTTP headers must contain valid HTTP values")
    if construction_error is not None:
        raise construction_error
    result["accept"] = "application/json"
    result["content-type"] = "application/json"
    return result


class BitcoinHttpTransport:
    """One-attempt, credential-scoped, streamed Bitcoin JSON-RPC transport."""

    def __init__(
        self,
        *,
        facts: BitcoinTransportFacts,
        api_key: str | None = None,
        endpoint: str | None = None,
        direct_endpoint: RpcEndpointConfig | str | None = None,
        headers: Mapping[str, str] | None = None,
        timeout: float = 30.0,
        http_client: httpx.AsyncClient | None = None,
        namespace: str = "bitcoin.rpc",
        max_batch_size: int = 100,
    ) -> None:
        self._max_batch_size = max_batch_size
        self._facts = facts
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
                raise ErpcConfigError("bitcoin_rpc does not support WebSocket URLs")
            self._target = _validate_http_url(config.http_url, direct=True)
            self._headers = dict(config.headers)
            self._redactions = direct_endpoint_redactions(config)
            self._available = True
        elif self._api_key is not None:
            root = endpoint or facts.hosted_target
            root = _validate_http_url(root, direct=False)
            target = root
            hosted_path = urlsplit(facts.hosted_target).path.strip("/")
            if hosted_path and not urlsplit(root).path.rstrip("/").endswith(f"/{hosted_path}"):
                target = _append_path(root, hosted_path)
            self._target = _remove_query_key(target, "api-key")
            self._headers = dict(headers or {})
            self._redactions = hosted_redactions(self._api_key, headers or {}, root)
            self._available = True
        else:
            self._target = ""
            self._headers = {}
            self._available = False

        self._request_headers = (
            _request_headers(
                direct=self._direct,
                headers=self._headers,
                api_key=self._api_key,
            )
            if self._available
            else httpx.Headers()
        )

    @property
    def endpoint(self) -> str:
        return _origin_root(self._target) if self._available else ""

    @property
    def method_names(self) -> tuple[str, ...]:
        return self._facts.method_names

    def wire_method(self, public_name: str) -> str:
        return self._facts.wire_method(public_name)

    async def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
        *,
        projector: BitcoinResultProjector | None = None,
    ) -> BitcoinJsonValue | Any:
        self._ensure_configured()
        request_id = self._id()
        response = await self._post(
            {
                "jsonrpc": "2.0",
                "id": request_id,
                "method": method,
                "params": params if params is not None else [],
            },
            options,
        )
        return unwrap_bitcoin_response(
            response, request_id, redactions=self._redactions, projector=projector
        )

    async def batch(
        self,
        calls: Sequence[RpcBatchCall],
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> list[BitcoinJsonValue]:
        self._ensure_configured()
        return await send_batch(
            calls,
            limit=self._max_batch_size,
            next_id=self._id,
            post=lambda requests: self._post(requests, options),
            id_matches=bitcoin_response_id_matches,
            raise_error=lambda response: raise_bitcoin_rpc_error(response, self._redactions),
            unwrap=lambda response, request_id: unwrap_bitcoin_response(
                response, request_id, redactions=self._redactions
            ),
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
        return parse_bitcoin_response(text)

    async def close(self) -> None:
        if self._owns_http_client:
            await self._http_client.aclose()


class BitcoinPendingRequest(PendingServiceRequest[T]):
    """An inert Bitcoin request; network I/O begins only when ``send`` is awaited."""

    __slots__ = ()


class BitcoinServiceMethods:
    """Base of the generated Bitcoin methods."""

    __slots__ = ("_transport",)

    def __init__(self, transport: BitcoinHttpTransport) -> None:
        self._transport = transport

    @property
    def endpoint(self) -> str:
        return self._transport.endpoint

    def _call(
        self,
        method: str,
        projector: Callable[[object], T],
        arguments: Sequence[Argument] = (),
    ) -> BitcoinPendingRequest[T]:
        params = cast(JsonRpcParams, service_params(arguments))

        async def execute(options: RequestOptions) -> T:
            value = await self._transport.request(method, params, options, projector=projector)
            return cast(T, value)

        return BitcoinPendingRequest(execute)


__all__ = [
    "BitcoinHttpTransport",
    "BitcoinPendingRequest",
    "BitcoinServiceMethods",
    "BitcoinTransportFacts",
    "bitcoin_transport_facts",
]
