"""Base JSON-RPC client, and the HTTP transport the EVM chain clients share."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import cast

import httpx

from ._documented_rpc_methods import BASE_RPC_METHODS, BaseRpcClient
from .bitcoin_transport import _origin_root, _post_once
from .config import RpcEndpointConfig, direct_endpoint_redactions
from .errors import ErpcInvalidResponseError, ErpcNotConfiguredError
from .near_transport import _request_headers, _set_api_key
from .subscriptions import (
    EthereumSubscriptions,
    UnavailableWebSocketJsonRpcTransport,
    WebSocketJsonRpcTransport,
)
from .transport import HttpJsonRpcTransport, _valid_id
from .types import JsonRpcId, JsonValue, RequestOptions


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
        self._request_headers = _request_headers(scoped_headers) if target else httpx.Headers()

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
        text = await _post_once(
            self._client, self._endpoint, self._request_headers, raw_body, self._timeout, options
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
        return _origin_root(url) if url else ""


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
    "create_base_client",
]
