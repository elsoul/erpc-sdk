//! The client that holds every service client.

mod transports;

use std::sync::Arc;

use self::transports::{
    avalanche_index_transports, bitcoin_rpc_transport, direct_rpc_transport,
    documented_rpc_transport, hosted_transport, legacy_rpc_transport, sui_grpc_web_transport,
    websocket_transport,
};
use crate::{
    AccountClient, ArbitrumClient, ArcClient, AvalancheClient, BaseClient, BitcoinClient,
    BscClient, ErpcClientConfig, EthereumClient, HttpJsonRpcTransport, HyperliquidClient,
    KaiaClient, MonadClient, NearClient, OptimismClient, PolygonClient, Result, RobinhoodClient,
    SolanaClient, SoneiumClient, SuiClient, SwapClient, TronClient, UsageClient,
    config::{ResolvedErpcClientConfig, ResolvedRpcEndpoint, endpoint_with_path},
    generated::documented_rpc_methods::{
        ARBITRUM_BATCH_LIMIT, ARC_BATCH_LIMIT, BASE_BATCH_LIMIT, BSC_BATCH_LIMIT,
        HYPERLIQUID_BATCH_LIMIT, KAIA_BATCH_LIMIT, MONAD_BATCH_LIMIT, NEAR_BATCH_LIMIT,
        OPTIMISM_BATCH_LIMIT, POLYGON_BATCH_LIMIT, ROBINHOOD_BATCH_LIMIT, SONEIUM_BATCH_LIMIT,
        TRON_BATCH_LIMIT,
    },
    rest::RestTransport,
};

/// A configured ERPC client containing all public service clients.
#[derive(Clone)]
pub struct ErpcClient {
    /// Account and token balance API.
    pub account: AccountClient,
    /// Arbitrum One HTTP JSON-RPC.
    pub arbitrum: ArbitrumClient,
    /// Avalanche C-Chain, native-chain, Index API, and subscriptions.
    pub avalanche: AvalancheClient,
    /// BNB Smart Chain mainnet HTTP JSON-RPC.
    pub bsc: BscClient,
    /// Arc mainnet HTTP JSON-RPC.
    pub arc: ArcClient,
    /// Base JSON-RPC and subscriptions.
    pub base: BaseClient,
    /// Bitcoin Core HTTP JSON-RPC.
    pub bitcoin: BitcoinClient,
    /// Standard Ethereum JSON-RPC and subscriptions.
    pub ethereum: EthereumClient,
    /// Kaia mainnet HTTP JSON-RPC.
    pub kaia: KaiaClient,
    /// Hyperliquid `HyperEVM` mainnet HTTP JSON-RPC.
    pub hyperliquid: HyperliquidClient,
    /// Monad mainnet HTTP JSON-RPC.
    pub monad: MonadClient,
    /// OP Mainnet HTTP JSON-RPC.
    pub optimism: OptimismClient,
    /// Robinhood Chain Public Mainnet HTTP JSON-RPC.
    pub robinhood: RobinhoodClient,
    /// Standard and extended Solana JSON-RPC and subscriptions.
    pub solana: SolanaClient,
    /// Polygon `PoS` mainnet HTTP JSON-RPC.
    pub polygon: PolygonClient,
    /// Soneium mainnet HTTP JSON-RPC.
    pub soneium: SoneiumClient,
    /// RPC-backed exact-input DEX quote client.
    pub swap: SwapClient,
    /// Monthly API key usage API.
    pub usage: UsageClient,
    /// NEAR mainnet HTTP JSON-RPC.
    pub near: NearClient,
    /// TRON mainnet HTTP JSON-RPC and wallet HTTP API.
    pub tron: TronClient,
    /// Sui mainnet binary gRPC-Web.
    pub sui: SuiClient,
}

impl ErpcClient {
    /// Creates a client after validating all configuration.
    #[allow(clippy::too_many_lines)]
    pub fn new(config: ErpcClientConfig) -> Result<Self> {
        let resolved = ResolvedErpcClientConfig::try_from(config)?;
        let http = ResolvedErpcClientConfig::http_client()?;
        let documented = |direct: &Option<ResolvedRpcEndpoint>, hosted, namespace, limit| {
            documented_rpc_transport(&resolved, direct.as_ref(), hosted, &http, namespace, limit)
        };
        let base_transport = documented(
            &resolved.base_rpc,
            &resolved.base_endpoint,
            "base.rpc",
            BASE_BATCH_LIMIT,
        );
        let arbitrum_transport = documented(
            &resolved.arbitrum_rpc,
            &resolved.arbitrum_endpoint,
            "arbitrum.rpc",
            ARBITRUM_BATCH_LIMIT,
        );
        let polygon_transport = documented(
            &resolved.polygon_rpc,
            &resolved.polygon_endpoint,
            "polygon.rpc",
            POLYGON_BATCH_LIMIT,
        );
        let bsc_transport = documented(
            &resolved.bsc_rpc,
            &resolved.bsc_endpoint,
            "bsc.rpc",
            BSC_BATCH_LIMIT,
        );
        let optimism_transport = documented(
            &resolved.optimism_rpc,
            &resolved.optimism_endpoint,
            "optimism.rpc",
            OPTIMISM_BATCH_LIMIT,
        );
        let kaia_transport = documented(
            &resolved.kaia_rpc,
            &resolved.kaia_endpoint,
            "kaia.rpc",
            KAIA_BATCH_LIMIT,
        );
        let soneium_transport = documented(
            &resolved.soneium_rpc,
            &resolved.soneium_endpoint,
            "soneium.rpc",
            SONEIUM_BATCH_LIMIT,
        );
        let monad_transport = documented(
            &resolved.monad_rpc,
            &resolved.monad_endpoint,
            "monad.rpc",
            MONAD_BATCH_LIMIT,
        );
        let hyperliquid_transport = documented(
            &resolved.hyperliquid_rpc,
            &resolved.hyperliquid_endpoint,
            "hyperliquid.rpc",
            HYPERLIQUID_BATCH_LIMIT,
        );
        let arc_transport = documented(
            &resolved.arc_rpc,
            &resolved.arc_endpoint,
            "arc.rpc",
            ARC_BATCH_LIMIT,
        );
        let robinhood_transport = documented(
            &resolved.robinhood_rpc,
            &resolved.robinhood_endpoint,
            "robinhood.rpc",
            ROBINHOOD_BATCH_LIMIT,
        );
        let near_transport = documented(
            &resolved.near_rpc,
            &resolved.near_endpoint,
            "near.rpc",
            NEAR_BATCH_LIMIT,
        );
        let tron_transport = documented(
            &resolved.tron_rpc,
            &resolved.tron_endpoint,
            "tron.rpc",
            TRON_BATCH_LIMIT,
        );
        // With only the JSON-RPC URL of a caller's node, the wallet calls stay
        // unconfigured: the hosted endpoint would be a different target.
        let tron_http = if resolved.tron_rpc.is_some() && resolved.tron_http.is_none() {
            Arc::new(HttpJsonRpcTransport::unavailable(
                "tron.wallet",
                resolved.timeout,
                http.clone(),
            ))
        } else {
            documented(
                &resolved.tron_http,
                &resolved.tron_endpoint,
                "tron.wallet",
                TRON_BATCH_LIMIT,
            )
        };
        let sui_transport = sui_grpc_web_transport(&resolved, &http)?;
        let bitcoin_transport = bitcoin_rpc_transport(&resolved, &http)?;
        let solana_transport = resolved.solana_rpc.as_ref().map_or_else(
            || legacy_rpc_transport(&resolved, resolved.endpoint.clone(), &http, "solana.rpc"),
            |endpoint| direct_rpc_transport(endpoint, &http, "solana.rpc", resolved.timeout),
        );
        let ethereum_transport = resolved.ethereum_rpc.as_ref().map_or_else(
            || {
                legacy_rpc_transport(
                    &resolved,
                    endpoint_with_path(&resolved.endpoint, "/eth"),
                    &http,
                    "ethereum.rpc",
                )
            },
            |endpoint| direct_rpc_transport(endpoint, &http, "ethereum.rpc", resolved.timeout),
        );
        let avalanche_c_transport = resolved.avalanche_c_rpc.as_ref().map_or_else(
            || {
                let transport = hosted_transport(
                    &resolved,
                    endpoint_with_path(&resolved.avalanche_endpoint, "/ava"),
                    &http,
                    "avalanche.rpc",
                );
                Arc::new(transport.with_evm_path("/ext/bc/C/rpc"))
            },
            |endpoint| direct_rpc_transport(endpoint, &http, "avalanche.rpc", resolved.timeout),
        );
        let avalanche_native_transport = legacy_rpc_transport(
            &resolved,
            endpoint_with_path(&resolved.avalanche_endpoint, "/ava"),
            &http,
            "avalanche.native",
        );
        let avalanche_index = avalanche_index_transports(&resolved, &http);
        let solana_ws = Arc::new(websocket_transport(
            &resolved,
            resolved.solana_rpc.as_ref(),
            &resolved.endpoint,
            "",
            "solana.subscriptions",
        )?);
        let ethereum_ws = Arc::new(websocket_transport(
            &resolved,
            resolved.ethereum_rpc.as_ref(),
            &resolved.endpoint,
            "/eth",
            "ethereum.subscriptions",
        )?);
        let avalanche_ws = Arc::new(websocket_transport(
            &resolved,
            resolved.avalanche_c_rpc.as_ref(),
            &resolved.avalanche_endpoint,
            "/ava-ws",
            "avalanche.subscriptions",
        )?);
        let base_ws = Arc::new(
            websocket_transport(
                &resolved,
                resolved.base_rpc.as_ref(),
                &resolved.base_endpoint,
                "",
                "base.subscriptions",
            )?
            .with_origin_endpoint(),
        );
        let (account_rest, user_rest) = if let Some(api_key) = &resolved.api_key {
            (
                RestTransport::new(
                    api_key.clone(),
                    resolved.account_endpoint.clone(),
                    resolved.headers.clone(),
                    resolved.timeout,
                    http.clone(),
                ),
                RestTransport::new(
                    api_key.clone(),
                    resolved.user_endpoint.clone(),
                    resolved.headers.clone(),
                    resolved.timeout,
                    http.clone(),
                ),
            )
        } else {
            (
                RestTransport::unavailable("account", resolved.timeout, http.clone()),
                RestTransport::unavailable("usage", resolved.timeout, http.clone()),
            )
        };
        let swap = SwapClient::new(
            Arc::clone(&ethereum_transport),
            Arc::clone(&avalanche_c_transport),
        );

        Ok(Self {
            account: AccountClient::new(account_rest),
            arbitrum: ArbitrumClient::new(arbitrum_transport),
            avalanche: AvalancheClient::new(
                &avalanche_c_transport,
                avalanche_native_transport,
                avalanche_ws,
                avalanche_index,
            ),
            bsc: BscClient::new(bsc_transport),
            arc: ArcClient::new(arc_transport),
            base: BaseClient::new(base_transport, base_ws),
            bitcoin: BitcoinClient::new(bitcoin_transport),
            ethereum: EthereumClient::new(ethereum_transport, ethereum_ws),
            kaia: KaiaClient::new(kaia_transport),
            hyperliquid: HyperliquidClient::new(hyperliquid_transport),
            monad: MonadClient::new(monad_transport),
            optimism: OptimismClient::new(optimism_transport),
            robinhood: RobinhoodClient::new(robinhood_transport),
            solana: SolanaClient::new(solana_transport, solana_ws),
            polygon: PolygonClient::new(polygon_transport),
            soneium: SoneiumClient::new(soneium_transport),
            swap,
            usage: UsageClient::new(user_rest),
            near: NearClient::new(near_transport),
            tron: TronClient::new(tron_transport, tron_http),
            sui: SuiClient::new(sui_transport),
        })
    }

    /// Builds a test client with a private deterministic swap clock.
    #[cfg(test)]
    pub(crate) fn new_with_swap_clock(
        config: ErpcClientConfig,
        clock: fn() -> u64,
    ) -> Result<Self> {
        let mut client = Self::new(config)?;
        client.swap = client.swap.with_clock(clock);
        Ok(client)
    }

    /// Closes all subscription connections. HTTP clients need no explicit close.
    pub async fn close(&self) {
        self.solana.subscriptions.close().await;
        self.ethereum.subscriptions.close().await;
        self.base.subscriptions().close().await;
        self.avalanche.subscriptions.close().await;
    }
}
