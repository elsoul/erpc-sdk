"""The ERPC client, and the client for Cloud reads."""

from __future__ import annotations

import httpx

from .._documented_rpc_methods import (
    ARBITRUM_BATCH_LIMIT,
    ARC_BATCH_LIMIT,
    BASE_BATCH_LIMIT,
    BSC_BATCH_LIMIT,
    HYPERLIQUID_BATCH_LIMIT,
    KAIA_BATCH_LIMIT,
    MONAD_BATCH_LIMIT,
    OPTIMISM_BATCH_LIMIT,
    POLYGON_BATCH_LIMIT,
    ROBINHOOD_BATCH_LIMIT,
    SONEIUM_BATCH_LIMIT,
    TRON_BATCH_LIMIT,
)
from ..arbitrum import ArbitrumClient, create_arbitrum_client
from ..arc import ArcClient, create_arc_client
from ..base import BaseClient, _EvmHttpTransport, create_base_client
from ..bitcoin import BitcoinClient, create_bitcoin_client
from ..bsc import BscClient, create_bsc_client
from ..config import (
    ErpcClientConfig,
    ErpcCloudClientConfig,
    RpcEndpointConfig,
    endpoint_with_path,
    websocket_url,
)
from ..hyperliquid import HyperliquidClient, create_hyperliquid_client
from ..kaia import KaiaClient, create_kaia_client
from ..monad import MonadClient, create_monad_client
from ..near import NearClient, create_near_client
from ..optimism import OptimismClient, create_optimism_client
from ..polygon import PolygonClient, create_polygon_client
from ..rest import (
    AccountClient,
    CloudCatalogClient,
    CloudCreditClient,
    CloudResourcesClient,
    UsageClient,
)
from ..robinhood import RobinhoodClient, create_robinhood_client
from ..soneium import SoneiumClient, create_soneium_client
from ..sui import SuiClient, create_sui_client
from ..swap import SwapClient
from ..transport import RestTransport, UnavailableRestTransport
from ..tron import TronClient, create_tron_client
from ._chains import _avalanche_client, _ethereum_client, _solana_client
from ._transports import (
    _bitcoin_transport,
    _near_transport,
    _rpc_transport,
    _sui_transport,
    _tron_http_transport,
    _websocket_transport,
)


class ErpcClient:
    """Async-first client for JSON-RPC, REST, streams, and subscriptions."""

    bitcoin: BitcoinClient
    base: BaseClient
    arbitrum: ArbitrumClient
    polygon: PolygonClient
    bsc: BscClient
    optimism: OptimismClient
    kaia: KaiaClient
    soneium: SoneiumClient
    monad: MonadClient
    hyperliquid: HyperliquidClient
    arc: ArcClient
    robinhood: RobinhoodClient
    near: NearClient
    tron: TronClient
    sui: SuiClient

    def __init__(
        self,
        config: ErpcClientConfig,
        *,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        client = http_client or httpx.AsyncClient(timeout=None, follow_redirects=False)
        self._http_client = client
        self._owns_http_client = http_client is None

        def evm_transport(
            chain: str,
            endpoint: RpcEndpointConfig | str,
            max_batch_size: int = 256,
        ) -> _EvmHttpTransport:
            return _EvmHttpTransport(
                endpoint=endpoint,
                api_key=config.api_key,
                headers=config.headers,
                timeout=config.timeout,
                http_client=client,
                namespace=f"{chain}.rpc",
                max_batch_size=max_batch_size,
            )

        bitcoin_transport = _bitcoin_transport(config, client)
        near_transport = _near_transport(config, client)
        sui_transport = _sui_transport(config, client)
        ethereum_transport = _rpc_transport(
            config,
            config.ethereum_rpc,
            endpoint_with_path(config.endpoint, "/eth"),
            "ethereum.rpc",
            client,
        )
        avalanche_transport = _rpc_transport(
            config,
            config.avalanche_c_rpc,
            endpoint_with_path(config.avalanche_endpoint, "/ava"),
            "avalanche.rpc",
            client,
            "/ext/bc/C/rpc",
        )
        base_ws = _websocket_transport(
            config,
            config.base_rpc,
            websocket_url(config.base_endpoint, config.api_key or "")
            if config.api_key is not None
            else "",
            "base.subscriptions",
        )
        self.solana = _solana_client(config, client)
        self.ethereum = _ethereum_client(config, ethereum_transport)
        self.avalanche = _avalanche_client(config, client, avalanche_transport)
        self.base = create_base_client(
            evm_transport("base", config.base_rpc or config.base_endpoint, BASE_BATCH_LIMIT),
            base_ws,
        )
        self.arbitrum = create_arbitrum_client(
            evm_transport(
                "arbitrum", config.arbitrum_rpc or config.arbitrum_endpoint, ARBITRUM_BATCH_LIMIT
            )
        )
        self.bitcoin = create_bitcoin_client(bitcoin_transport)
        self.polygon = create_polygon_client(
            evm_transport(
                "polygon", config.polygon_rpc or config.polygon_endpoint, POLYGON_BATCH_LIMIT
            )
        )
        self.bsc = create_bsc_client(
            evm_transport("bsc", config.bsc_rpc or config.bsc_endpoint, BSC_BATCH_LIMIT)
        )
        self.optimism = create_optimism_client(
            evm_transport(
                "optimism", config.optimism_rpc or config.optimism_endpoint, OPTIMISM_BATCH_LIMIT
            )
        )
        self.kaia = create_kaia_client(
            evm_transport("kaia", config.kaia_rpc or config.kaia_endpoint, KAIA_BATCH_LIMIT)
        )
        self.soneium = create_soneium_client(
            evm_transport(
                "soneium", config.soneium_rpc or config.soneium_endpoint, SONEIUM_BATCH_LIMIT
            )
        )
        self.monad = create_monad_client(
            evm_transport("monad", config.monad_rpc or config.monad_endpoint, MONAD_BATCH_LIMIT)
        )
        self.hyperliquid = create_hyperliquid_client(
            evm_transport(
                "hyperliquid",
                config.hyperliquid_rpc or config.hyperliquid_endpoint,
                HYPERLIQUID_BATCH_LIMIT,
            )
        )
        self.arc = create_arc_client(
            evm_transport("arc", config.arc_rpc or config.arc_endpoint, ARC_BATCH_LIMIT)
        )
        self.robinhood = create_robinhood_client(
            evm_transport(
                "robinhood",
                config.robinhood_rpc or config.robinhood_endpoint,
                ROBINHOOD_BATCH_LIMIT,
            )
        )
        self.near = create_near_client(near_transport)
        self.tron = create_tron_client(
            evm_transport("tron", config.tron_rpc or config.tron_endpoint, TRON_BATCH_LIMIT),
            _tron_http_transport(config, client),
        )
        self.sui = create_sui_client(sui_transport)
        self.swap = SwapClient(ethereum_transport, avalanche_transport)
        self._bitcoin_transport = bitcoin_transport
        self._near_transport = near_transport
        self._sui_transport = sui_transport
        if config.api_key is None:
            self.account = AccountClient(UnavailableRestTransport("account"))
            self.usage = UsageClient(UnavailableRestTransport("usage"))
        else:
            self.account = AccountClient(
                RestTransport(
                    credential=config.api_key,
                    endpoint=config.account_endpoint,
                    headers=config.headers,
                    timeout=config.timeout,
                    client=client,
                )
            )
            self.usage = UsageClient(
                RestTransport(
                    credential=config.api_key,
                    endpoint=config.user_endpoint,
                    headers=config.headers,
                    timeout=config.timeout,
                    client=client,
                )
            )

    async def close(self) -> None:
        chains = (self.solana, self.ethereum, self.base, self.avalanche)
        # While one connection closes, the listeners of the others would still be called.
        for chain in chains:
            chain.subscriptions._closings += 1
        for chain in chains:
            await chain.subscriptions.close()
        await self._bitcoin_transport.close()
        await self._near_transport.close()
        await self._sui_transport.close()
        if self._owns_http_client:
            await self._http_client.aclose()

    async def __aenter__(self) -> ErpcClient:
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.close()


class ErpcCloudClient:
    """Scoped Cloud catalog, credit, resource, and usage reads."""

    def __init__(
        self,
        config: ErpcCloudClientConfig,
        *,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        client = http_client or httpx.AsyncClient(timeout=None, follow_redirects=False)
        self._http_client = client
        self._owns_http_client = http_client is None
        transport = RestTransport(
            credential=config.access_token,
            endpoint=config.endpoint,
            headers=config.headers,
            timeout=config.timeout,
            client=client,
        )
        self.catalog = CloudCatalogClient(transport)
        self.credit = CloudCreditClient(transport)
        self.resources = CloudResourcesClient(transport)
        self.usage = UsageClient(transport)
        self._closed = False

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        if self._owns_http_client:
            await self._http_client.aclose()

    async def __aenter__(self) -> ErpcCloudClient:
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.close()


def create_erpc_client(
    config: ErpcClientConfig, *, http_client: httpx.AsyncClient | None = None
) -> ErpcClient:
    return ErpcClient(config, http_client=http_client)


def create_erpc_cloud_client(
    config: ErpcCloudClientConfig, *, http_client: httpx.AsyncClient | None = None
) -> ErpcCloudClient:
    return ErpcCloudClient(config, http_client=http_client)
