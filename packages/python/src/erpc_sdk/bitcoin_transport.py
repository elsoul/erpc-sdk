"""Dedicated streamed HTTP transport for the Bitcoin client."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, TypeVar, cast
from urllib.parse import urlsplit

import httpx

from ._batch import _values_or_raise
from ._http_post import (
    _append_path,
    _JsonRpcServiceTransport,
    _validate_http_url,
    _with_api_key,
)
from ._http_request import JSON_HEADERS
from ._service_rpc import Argument, PendingBatchableRequest, send_batch, service_params
from ._service_rpc import PendingServiceRequest as PendingServiceRequest
from .bitcoin_codec import BITCOIN_RESPONSE_LIMITS as BITCOIN_RESPONSE_LIMITS
from .bitcoin_codec import (
    BitcoinJsonValue,
    BitcoinResultProjector,
    bitcoin_response_id_matches,
    parse_bitcoin_response,
    raise_bitcoin_rpc_error,
    unwrap_bitcoin_response,
)
from .config import RpcEndpointConfig, hosted_redactions
from .config import direct_endpoint_redactions as direct_endpoint_redactions
from .errors import ErpcAbortedError as ErpcAbortedError
from .errors import ErpcConfigError, ErpcError
from .errors import ErpcHttpError as ErpcHttpError
from .errors import ErpcInvalidResponseError as ErpcInvalidResponseError
from .errors import ErpcNotConfiguredError as ErpcNotConfiguredError
from .errors import ErpcTimeoutError as ErpcTimeoutError
from .errors import ErpcTransportError as ErpcTransportError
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


class BitcoinHttpTransport(_JsonRpcServiceTransport):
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
        super().__init__(
            api_key=api_key,
            timeout=timeout,
            http_client=http_client,
            namespace=namespace,
            max_batch_size=max_batch_size,
        )
        self._facts = facts
        if direct_endpoint is not None:
            self._use_direct(direct_endpoint, headers, "bitcoin_rpc")
        elif self._api_key is not None:
            root = _validate_http_url(endpoint or facts.hosted_target)
            target = root
            hosted_path = urlsplit(facts.hosted_target).path.strip("/")
            if hosted_path and not urlsplit(root).path.rstrip("/").endswith(f"/{hosted_path}"):
                target = _append_path(root, hosted_path)
            self._use(
                _with_api_key(target, None),
                headers or {},
                hosted_redactions(self._api_key, headers or {}, root),
                JSON_HEADERS | {"authorization": f"Bearer {self._api_key}"},
                rpc_key=True,
            )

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
        return _values_or_raise(await self._batch_results(calls, options, settled=False))

    async def _batch_results(
        self, calls: Sequence[RpcBatchCall], options: RequestOptions, *, settled: bool
    ) -> Iterator[BitcoinJsonValue | ErpcError]:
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
            settled=settled,
        )

    async def _post(self, body: object, options: RequestOptions) -> object:
        limit = BITCOIN_RESPONSE_LIMITS.decoded_entity_bytes
        return parse_bitcoin_response(await self._post_text(body, options, limit))


class BitcoinPendingRequest(PendingBatchableRequest[T]):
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

        pending = BitcoinPendingRequest(execute)
        pending._calls = ({"method": method},)
        return pending


__all__ = [
    "BitcoinHttpTransport",
    "BitcoinPendingRequest",
    "BitcoinServiceMethods",
    "BitcoinTransportFacts",
    "bitcoin_transport_facts",
]
