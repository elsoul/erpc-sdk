"""Base JSON-RPC client, and the HTTP transport the EVM chain clients share."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import cast

import httpx

from ._documented_rpc_methods import BASE_RPC_METHODS, BaseRpcClient, EvmCoreMethods
from ._http_post import _post_once, _with_api_key
from ._http_request import _request_headers
from .config import RpcEndpointConfig, direct_endpoint_redactions
from .config._endpoints import _origin_url
from .errors import ErpcConfigError, ErpcInvalidResponseError, ErpcNotConfiguredError
from .subscriptions import (
    EthereumSubscriptions,
    UnavailableWebSocketJsonRpcTransport,
    WebSocketJsonRpcTransport,
)
from .transport import HttpJsonRpcTransport, _valid_id
from .types import JsonRpcId, JsonValue, RequestOptions

# This name, SealedEvmTransportFacts and sealed_evm_transport_facts stay for
# code written against 0.14. The SDK itself no longer uses them.
SealedEvmRpcClient = EvmCoreMethods


@dataclass(frozen=True, slots=True)
class SealedEvmTransportFacts:
    """Immutable selected client/method facts from the accepted A contract."""

    hosted_target: str
    method_names: tuple[str, ...]
    public_methods: tuple[tuple[str, str], ...]

    def wire_method(self, public_name: str) -> str:
        for candidate, wire_name in self.public_methods:
            if candidate == public_name:
                return wire_name
        raise ErpcConfigError("sealed EVM public method is absent from the accepted contract")


def sealed_evm_transport_facts(
    contract: Mapping[str, object],
    client_contract_id: str,
) -> SealedEvmTransportFacts:
    """Select one sealed-EVM client from accepted A data for source-unit tests."""

    try:
        clients = contract["clientContracts"]
        method_sets = contract["methodSets"]
        if not isinstance(clients, list) or not isinstance(method_sets, list):
            raise ErpcConfigError("sealed EVM contract facts are unavailable")
        client = next(
            item
            for item in clients
            if isinstance(item, dict) and item.get("clientContractId") == client_contract_id
        )
        modes = client["endpointModes"]
        method_set_id = client["methodSetId"]
        if not isinstance(modes, list) or not isinstance(method_set_id, str):
            raise ErpcConfigError("sealed EVM contract facts are unavailable")
        hosted = next(
            item for item in modes if isinstance(item, dict) and item.get("mode") == "hosted"
        )
        target = hosted.get("defaultTarget")
        method_set = next(
            item
            for item in method_sets
            if isinstance(item, dict) and item.get("methodSetId") == method_set_id
        )
        capabilities = method_set["capabilities"]
        if not isinstance(target, str) or not isinstance(capabilities, list):
            raise ErpcConfigError("sealed EVM contract facts are unavailable")
        selected: list[tuple[str, str]] = []
        for capability in capabilities:
            if not isinstance(capability, dict):
                raise ErpcConfigError("sealed EVM contract facts are unavailable")
            wire_name = capability.get("wireOperation")
            public_names = capability.get("publicNames")
            public_name = public_names.get("python") if isinstance(public_names, dict) else None
            if not isinstance(wire_name, str) or not isinstance(public_name, str):
                raise ErpcConfigError("sealed EVM contract facts are unavailable")
            selected.append((public_name, wire_name))
        methods = tuple(wire_name for _, wire_name in selected)
    except (KeyError, StopIteration, TypeError):
        raise ErpcConfigError("sealed EVM contract facts are unavailable") from None
    if len(methods) != len(capabilities) or not methods:
        raise ErpcConfigError("sealed EVM contract facts are unavailable")
    return SealedEvmTransportFacts(target, methods, tuple(selected))


class _EvmHttpTransport(HttpJsonRpcTransport):
    """One attempt per call, without redirects, client defaults, or unbounded bodies.

    A string endpoint is hosted and needs the API key; an ``RpcEndpointConfig`` is
    caller-owned and never receives it.
    """

    def __init__(
        self,
        *,
        endpoint: RpcEndpointConfig | str,
        api_key: str | None = None,
        headers: Mapping[str, str] | None = None,
        timeout: float = 30.0,
        http_client: httpx.AsyncClient,
        namespace: str,
        max_batch_size: int = 256,
    ) -> None:
        if isinstance(endpoint, RpcEndpointConfig):
            target = endpoint.http_url
            scoped_headers = endpoint.headers
            redactions = direct_endpoint_redactions(endpoint)
        else:
            target = _with_api_key(endpoint, api_key) if api_key else ""
            scoped_headers = headers or {}
            redactions = ()
        super().__init__(
            api_key=api_key,
            endpoint=target,
            headers=scoped_headers,
            timeout=timeout,
            client=http_client,
            max_batch_size=max_batch_size,
            direct=isinstance(endpoint, RpcEndpointConfig),
            redactions=redactions,
        )
        self._namespace = namespace
        self._request_headers = _request_headers(scoped_headers) if target else httpx.Headers()

    @property
    def endpoint(self) -> str:
        return _origin_url(self._endpoint) if self._endpoint else ""

    async def _post(self, endpoint: str, body: object, options: RequestOptions) -> object:
        if not endpoint:
            raise ErpcNotConfiguredError(self._namespace)
        try:
            raw_body = json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        except (TypeError, ValueError):
            raise ErpcInvalidResponseError() from None
        text = await _post_once(
            self._client,
            endpoint,
            self._request_headers,
            raw_body,
            self._timeout,
            options,
            self._redactions,
            rpc_key=not self._direct,
        )
        parse_error: ErpcInvalidResponseError | None = None
        try:
            response: object = json.loads(text)
        except (TypeError, ValueError, RecursionError):
            parse_error = ErpcInvalidResponseError()
        if parse_error is not None:
            raise parse_error
        return response

    def _unwrap(self, response: object, expected_id: JsonRpcId) -> JsonValue:
        if (
            not isinstance(response, dict)
            or not _valid_id(response.get("id"))
            or response["id"] != expected_id
        ):
            raise ErpcInvalidResponseError()
        error = response.get("error")
        if error is not None:
            if not isinstance(error, dict):
                raise ErpcInvalidResponseError()
            self._raise_rpc(error)
        if "result" not in response:
            raise ErpcInvalidResponseError()
        return cast(JsonValue, response["result"])


class BaseSubscriptions(EthereumSubscriptions):
    """Base subscriptions; ``endpoint`` hides the path, which may hold a credential."""

    @property
    def endpoint(self) -> str:
        url = self._transport.endpoint
        return _origin_url(url) if url else ""


def _unavailable_subscriptions() -> BaseSubscriptions:
    return BaseSubscriptions(UnavailableWebSocketJsonRpcTransport("base.subscriptions"))


@dataclass(frozen=True, slots=True)
class BaseClient:
    rpc: BaseRpcClient
    subscriptions: BaseSubscriptions = field(
        default_factory=_unavailable_subscriptions, compare=False
    )


def create_base_client(
    transport: _EvmHttpTransport,
    websocket: WebSocketJsonRpcTransport | None = None,
) -> BaseClient:
    rpc = BaseRpcClient(transport)
    return BaseClient(rpc) if websocket is None else BaseClient(rpc, BaseSubscriptions(websocket))


__all__ = [
    "BASE_RPC_METHODS",
    "BaseClient",
    "BaseRpcClient",
    "BaseSubscriptions",
    "SealedEvmTransportFacts",
    "create_base_client",
    "sealed_evm_transport_facts",
]
