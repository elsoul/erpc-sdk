"""The transports that the settings of a client ask for."""

from __future__ import annotations

import httpx

from .._documented_rpc_methods import BITCOIN_BATCH_LIMIT, NEAR_BATCH_LIMIT
from .._rpc_network_contract_data import RPC_NETWORK_CONTRACT as _RPC_NETWORK_CONTRACT
from .._sui_grpc_web import SuiGrpcWebTransport
from ..bitcoin_transport import BitcoinHttpTransport, bitcoin_transport_facts
from ..config import ErpcClientConfig, RpcEndpointConfig, direct_endpoint_redactions
from ..near_transport import NearHttpTransport
from ..subscriptions import UnavailableWebSocketJsonRpcTransport, WebSocketJsonRpcTransport
from ..transport import HttpJsonRpcTransport, UnavailableHttpJsonRpcTransport
from ..tron_transport import TronHttpTransport

_BITCOIN_TRANSPORT_FACTS = bitcoin_transport_facts(_RPC_NETWORK_CONTRACT)


def _rpc_transport(
    config: ErpcClientConfig,
    override: RpcEndpointConfig | None,
    legacy_endpoint: str,
    namespace: str,
    client: httpx.AsyncClient,
    evm_path: str | None = None,
) -> HttpJsonRpcTransport:
    if override is not None:
        return HttpJsonRpcTransport(
            api_key=None,
            endpoint=override.http_url,
            headers=override.headers,
            timeout=config.timeout,
            client=client,
            direct=True,
            redactions=direct_endpoint_redactions(override),
        )
    if config.api_key is None:
        return UnavailableHttpJsonRpcTransport(namespace)
    return HttpJsonRpcTransport(
        api_key=config.api_key,
        endpoint=legacy_endpoint,
        headers=config.headers,
        timeout=config.timeout,
        client=client,
        evm_path=evm_path,
    )


def _bitcoin_transport(
    config: ErpcClientConfig,
    client: httpx.AsyncClient,
) -> BitcoinHttpTransport:
    if config.bitcoin_rpc is not None:
        return BitcoinHttpTransport(
            facts=_BITCOIN_TRANSPORT_FACTS,
            max_batch_size=BITCOIN_BATCH_LIMIT,
            direct_endpoint=config.bitcoin_rpc,
            timeout=config.timeout,
            http_client=client,
        )
    if config.api_key is None:
        return BitcoinHttpTransport(
            facts=_BITCOIN_TRANSPORT_FACTS,
            max_batch_size=BITCOIN_BATCH_LIMIT,
            timeout=config.timeout,
            http_client=client,
        )
    return BitcoinHttpTransport(
        facts=_BITCOIN_TRANSPORT_FACTS,
        max_batch_size=BITCOIN_BATCH_LIMIT,
        api_key=config.api_key,
        endpoint=config.endpoint,
        headers=config.headers,
        timeout=config.timeout,
        http_client=client,
    )


def _near_transport(
    config: ErpcClientConfig,
    client: httpx.AsyncClient,
) -> NearHttpTransport:
    if config.near_rpc is not None:
        return NearHttpTransport(
            max_batch_size=NEAR_BATCH_LIMIT,
            direct_endpoint=config.near_rpc,
            timeout=config.timeout,
            http_client=client,
        )
    if config.api_key is None:
        return NearHttpTransport(
            max_batch_size=NEAR_BATCH_LIMIT,
            timeout=config.timeout,
            http_client=client,
            namespace="near.rpc",
        )
    return NearHttpTransport(
        max_batch_size=NEAR_BATCH_LIMIT,
        api_key=config.api_key,
        endpoint=config.near_endpoint,
        headers=config.headers,
        timeout=config.timeout,
        http_client=client,
    )


def _tron_http_transport(
    config: ErpcClientConfig,
    client: httpx.AsyncClient,
) -> TronHttpTransport:
    # With only the JSON-RPC URL of a caller's node, the wallet calls stay
    # unconfigured: sending them to the hosted endpoint would change the target.
    hosted = config.tron_endpoint if config.tron_rpc is None else None
    return TronHttpTransport(
        endpoint=config.tron_http or hosted,
        api_key=config.api_key,
        headers=config.headers,
        timeout=config.timeout,
        http_client=client,
    )


def _sui_transport(
    config: ErpcClientConfig,
    client: httpx.AsyncClient,
) -> SuiGrpcWebTransport:
    if config.sui_grpc_web is not None:
        return SuiGrpcWebTransport(
            direct_endpoint=config.sui_grpc_web,
            timeout=config.timeout,
            http_client=client,
        )
    if config.api_key is None:
        return SuiGrpcWebTransport(
            timeout=config.timeout,
            http_client=client,
            namespace="sui.grpc",
        )
    return SuiGrpcWebTransport(
        api_key=config.api_key,
        endpoint=config.sui_endpoint,
        headers=config.headers,
        timeout=config.timeout,
        http_client=client,
    )


def _legacy_rpc_transport(
    config: ErpcClientConfig,
    endpoint: str,
    namespace: str,
    client: httpx.AsyncClient,
) -> HttpJsonRpcTransport:
    if config.api_key is None:
        return UnavailableHttpJsonRpcTransport(namespace)
    return HttpJsonRpcTransport(
        api_key=config.api_key,
        endpoint=endpoint,
        headers=config.headers,
        timeout=config.timeout,
        client=client,
    )


def _shared_or_unavailable(
    selected: HttpJsonRpcTransport,
    config: ErpcClientConfig,
    override: RpcEndpointConfig | None,
    namespace: str,
) -> HttpJsonRpcTransport:
    """Preserve shared legacy/direct IDs while naming keyless failures locally."""
    if config.api_key is None and override is None:
        return UnavailableHttpJsonRpcTransport(namespace)
    return selected


def _websocket_transport(
    config: ErpcClientConfig,
    override: RpcEndpointConfig | None,
    legacy_url: str,
    namespace: str,
) -> WebSocketJsonRpcTransport:
    if override is not None:
        if override.websocket_url is None:
            return UnavailableWebSocketJsonRpcTransport(namespace)
        return WebSocketJsonRpcTransport(
            override.websocket_url,
            "",
            config.timeout,
            direct=True,
            redactions=direct_endpoint_redactions(override),
        )
    if config.api_key is None:
        return UnavailableWebSocketJsonRpcTransport(namespace)
    return WebSocketJsonRpcTransport(legacy_url, config.api_key, config.timeout)
