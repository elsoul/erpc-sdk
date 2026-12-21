"""Base JSON-RPC client, and the HTTP transport the EVM chain clients share."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, cast
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx

from ._documented_rpc import string_result
from ._documented_rpc_methods import BASE_RPC_METHODS, BaseRpcClient
from .bitcoin_codec import BITCOIN_RESPONSE_LIMITS
from .bitcoin_transport import _close_response, _read_stream_text, _run_with_deadline
from .config import RpcEndpointConfig, direct_endpoint_redactions
from .errors import (
    ErpcConfigError,
    ErpcHttpError,
    ErpcInvalidResponseError,
    ErpcNotConfiguredError,
    ErpcTransportError,
)
from .rpc import PendingRpcRequest
from .subscriptions import (
    EthereumSubscriptions,
    UnavailableWebSocketJsonRpcTransport,
    WebSocketJsonRpcTransport,
)
from .transport import HttpJsonRpcTransport, _valid_id
from .types import JsonRpcId, JsonValue, RequestOptions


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


def _origin_root(value: str) -> str:
    parsed = urlsplit(value)
    return urlunsplit((parsed.scheme, parsed.netloc, "/", "", ""))


def _set_api_key(value: str, api_key: str) -> str:
    parsed = urlsplit(value)
    pairs = [
        (name, item)
        for name, item in parse_qsl(parsed.query, keep_blank_values=True)
        if name.lower() != "api-key"
    ]
    pairs.append(("api-key", api_key))
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urlencode(pairs), ""))


def _evm_headers(headers: Mapping[str, str]) -> httpx.Headers:
    try:
        result = httpx.Headers(dict(headers))
    except (TypeError, UnicodeError, ValueError):
        raise ErpcConfigError("HTTP headers must contain valid HTTP values") from None
    result["accept"] = "application/json"
    result["content-type"] = "application/json"
    return result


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
            target = _set_api_key(endpoint, api_key) if api_key else ""
            scoped_headers = headers or {}
            redactions = (api_key,) if api_key else ()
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
        self._request_headers = _evm_headers(scoped_headers) if target else httpx.Headers()

    @property
    def endpoint(self) -> str:
        return _origin_root(self._endpoint) if self._endpoint else ""

    async def _post(self, body: object, options: RequestOptions) -> object:
        if not self._endpoint:
            raise ErpcNotConfiguredError(self._namespace)
        try:
            raw_body = json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        except (TypeError, ValueError):
            raise ErpcInvalidResponseError() from None
        text = await _run_with_deadline(self._send_and_read(raw_body), self._timeout, options)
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

    async def _send_and_read(self, raw_body: bytes) -> str:
        response: httpx.Response | None = None
        response_text: str | None = None
        failure: ErpcHttpError | ErpcInvalidResponseError | ErpcTransportError | None = None
        try:
            request = httpx.Request(
                "POST",
                self._endpoint,
                headers=self._request_headers,
                content=raw_body,
            )
            response = await self._client.send(
                request,
                auth=None,
                follow_redirects=False,
                stream=True,
            )
            if not response.is_success:
                raise ErpcHttpError(response.status_code)
            response_text = await _read_stream_text(
                response,
                max_bytes=BITCOIN_RESPONSE_LIMITS.decoded_entity_bytes,
            )
        except ErpcHttpError as error:
            failure = error
        except ErpcInvalidResponseError as error:
            failure = error
        except ErpcTransportError as error:
            failure = error
        except httpx.HTTPError:
            failure = ErpcTransportError()
        finally:
            await _close_response(response)
        if failure is not None:
            raise failure
        if response_text is None:
            raise ErpcTransportError()
        return response_text


class SealedEvmRpcClient:
    """Three string reads and no generic call; TRON offers only these."""

    __slots__ = ("_transport",)

    def __init__(self, transport: _EvmHttpTransport) -> None:
        self._transport = transport

    @property
    def endpoint(self) -> str:
        return self._transport.endpoint

    def eth_chain_id(self) -> PendingRpcRequest[str]:
        return PendingRpcRequest(self._transport, "eth_chainId", [], string_result)

    def eth_get_balance(
        self,
        address: str,
        block: str | None = None,
    ) -> PendingRpcRequest[str]:
        params: list[JsonValue] = [address]
        if block is not None:
            params.append(block)
        return PendingRpcRequest(self._transport, "eth_getBalance", params, string_result)

    def eth_call(
        self,
        transaction: Mapping[str, Any],
        block: str | None = None,
        state_override: Mapping[str, Any] | None = None,
    ) -> PendingRpcRequest[str]:
        params: list[JsonValue] = [dict(transaction)]
        if block is not None:
            params.append(block)
        if state_override is not None:
            params.append(dict(state_override))
        return PendingRpcRequest(self._transport, "eth_call", params, string_result)


class BaseSubscriptions(EthereumSubscriptions):
    """Base subscriptions; ``endpoint`` hides the path, which may hold a credential."""

    @property
    def endpoint(self) -> str:
        url = self._transport.endpoint
        return _origin_root(url) if url else ""


def _unavailable_subscriptions() -> BaseSubscriptions:
    return BaseSubscriptions(UnavailableWebSocketJsonRpcTransport("base.subscriptions"))


@dataclass(frozen=True, slots=True)
class BaseClient:
    rpc: BaseRpcClient
    subscriptions: BaseSubscriptions = field(default_factory=_unavailable_subscriptions)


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
