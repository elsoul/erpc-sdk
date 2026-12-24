//! Configuration of the whole client.

use std::time::Duration;

use super::{
    defaults::{
        DEFAULT_ACCOUNT_ENDPOINT, DEFAULT_ARBITRUM_ENDPOINT, DEFAULT_ARC_ENDPOINT,
        DEFAULT_AVALANCHE_ENDPOINT, DEFAULT_BASE_ENDPOINT, DEFAULT_BSC_ENDPOINT, DEFAULT_ENDPOINT,
        DEFAULT_HYPERLIQUID_ENDPOINT, DEFAULT_KAIA_ENDPOINT, DEFAULT_MONAD_ENDPOINT,
        DEFAULT_NEAR_ENDPOINT, DEFAULT_OPTIMISM_ENDPOINT, DEFAULT_POLYGON_ENDPOINT,
        DEFAULT_ROBINHOOD_ENDPOINT, DEFAULT_SONEIUM_ENDPOINT, DEFAULT_SUI_ENDPOINT,
        DEFAULT_TIMEOUT, DEFAULT_TRON_ENDPOINT, DEFAULT_USER_ENDPOINT,
    },
    endpoints::{RpcEndpointConfig, SuiGrpcWebEndpointConfig},
};

/// Configuration used to create an [`crate::ErpcClient`].
///
/// The client sends the API key to `endpoint` and to the URL in every field that ends in
/// `_endpoint`. Your own node belongs in `<chain>_rpc`, `tron_http`, or `sui_grpc_web`, which
/// never receive the key.
#[derive(Clone)]
pub struct ErpcClientConfig {
    /// ERPC API key. It is held in memory and omitted from debug output.
    pub(super) api_key: String,
    /// Optional JSON-RPC endpoint override.
    pub endpoint: String,
    /// Optional Avalanche endpoint override.
    pub avalanche_endpoint: String,
    /// Optional account endpoint override.
    pub account_endpoint: String,
    /// Optional user endpoint override.
    pub user_endpoint: String,
    /// Extra request headers.
    pub headers: Vec<(String, String)>,
    /// Request timeout.
    pub timeout: Duration,
    /// Optional caller-owned Solana JSON-RPC endpoint.
    pub solana_rpc: Option<RpcEndpointConfig>,
    /// Optional caller-owned Ethereum JSON-RPC endpoint.
    pub ethereum_rpc: Option<RpcEndpointConfig>,
    /// Optional caller-owned Avalanche C-Chain JSON-RPC endpoint.
    pub avalanche_c_rpc: Option<RpcEndpointConfig>,
    /// Optional caller-owned Bitcoin JSON-RPC endpoint.
    pub bitcoin_rpc: Option<RpcEndpointConfig>,
    /// Hosted Base JSON-RPC endpoint override.
    pub base_endpoint: String,
    /// Optional caller-owned Base JSON-RPC endpoint.
    pub base_rpc: Option<RpcEndpointConfig>,
    /// Hosted Arbitrum One JSON-RPC endpoint override.
    pub arbitrum_endpoint: String,
    /// Optional caller-owned Arbitrum One JSON-RPC endpoint.
    pub arbitrum_rpc: Option<RpcEndpointConfig>,
    /// Hosted Polygon `PoS` mainnet JSON-RPC endpoint override.
    pub polygon_endpoint: String,
    /// Optional caller-owned Polygon `PoS` mainnet JSON-RPC endpoint.
    pub polygon_rpc: Option<RpcEndpointConfig>,
    /// Hosted BNB Smart Chain mainnet JSON-RPC endpoint override.
    pub bsc_endpoint: String,
    /// Optional caller-owned BNB Smart Chain mainnet JSON-RPC endpoint.
    pub bsc_rpc: Option<RpcEndpointConfig>,
    /// Hosted OP Mainnet JSON-RPC endpoint override.
    pub optimism_endpoint: String,
    /// Optional caller-owned OP Mainnet JSON-RPC endpoint.
    pub optimism_rpc: Option<RpcEndpointConfig>,
    /// Hosted Kaia mainnet JSON-RPC endpoint override.
    pub kaia_endpoint: String,
    /// Optional caller-owned Kaia mainnet JSON-RPC endpoint.
    pub kaia_rpc: Option<RpcEndpointConfig>,
    /// Hosted Soneium mainnet JSON-RPC endpoint override.
    pub soneium_endpoint: String,
    /// Optional caller-owned Soneium mainnet JSON-RPC endpoint.
    pub soneium_rpc: Option<RpcEndpointConfig>,
    /// Hosted Monad mainnet JSON-RPC endpoint override.
    pub monad_endpoint: String,
    /// Optional caller-owned Monad mainnet JSON-RPC endpoint.
    pub monad_rpc: Option<RpcEndpointConfig>,
    /// Hosted Hyperliquid `HyperEVM` mainnet JSON-RPC endpoint override.
    pub hyperliquid_endpoint: String,
    /// Optional caller-owned Hyperliquid `HyperEVM` mainnet JSON-RPC endpoint.
    pub hyperliquid_rpc: Option<RpcEndpointConfig>,
    /// Hosted Arc mainnet JSON-RPC endpoint override.
    pub arc_endpoint: String,
    /// Optional caller-owned Arc mainnet JSON-RPC endpoint.
    pub arc_rpc: Option<RpcEndpointConfig>,
    /// Hosted Robinhood Chain Public Mainnet JSON-RPC endpoint override.
    pub robinhood_endpoint: String,
    /// Optional caller-owned Robinhood Chain Public Mainnet JSON-RPC endpoint.
    pub robinhood_rpc: Option<RpcEndpointConfig>,
    /// Hosted NEAR mainnet endpoint override.
    pub near_endpoint: String,
    /// Optional caller-owned NEAR JSON-RPC endpoint.
    pub near_rpc: Option<RpcEndpointConfig>,
    /// Hosted TRON mainnet endpoint override.
    pub tron_endpoint: String,
    /// Optional caller-owned TRON JSON-RPC endpoint.
    pub tron_rpc: Option<RpcEndpointConfig>,
    /// Optional caller-owned TRON HTTP API base URL, for `tron.wallet()` and
    /// `tron.wallet_solidity()`.
    pub tron_http: Option<RpcEndpointConfig>,
    /// Hosted Sui binary gRPC-Web endpoint override.
    pub sui_endpoint: String,
    /// Optional caller-owned Sui binary gRPC-Web endpoint.
    pub sui_grpc_web: Option<SuiGrpcWebEndpointConfig>,
}

impl ErpcClientConfig {
    /// Starts a configuration with production endpoints and a 30-second timeout.
    #[must_use]
    pub fn new(api_key: impl Into<String>) -> Self {
        Self {
            api_key: api_key.into(),
            endpoint: DEFAULT_ENDPOINT.to_owned(),
            avalanche_endpoint: DEFAULT_AVALANCHE_ENDPOINT.to_owned(),
            account_endpoint: DEFAULT_ACCOUNT_ENDPOINT.to_owned(),
            user_endpoint: DEFAULT_USER_ENDPOINT.to_owned(),
            headers: Vec::new(),
            timeout: DEFAULT_TIMEOUT,
            solana_rpc: None,
            ethereum_rpc: None,
            avalanche_c_rpc: None,
            bitcoin_rpc: None,
            base_endpoint: DEFAULT_BASE_ENDPOINT.to_owned(),
            base_rpc: None,
            arbitrum_endpoint: DEFAULT_ARBITRUM_ENDPOINT.to_owned(),
            arbitrum_rpc: None,
            polygon_endpoint: DEFAULT_POLYGON_ENDPOINT.to_owned(),
            polygon_rpc: None,
            bsc_endpoint: DEFAULT_BSC_ENDPOINT.to_owned(),
            bsc_rpc: None,
            optimism_endpoint: DEFAULT_OPTIMISM_ENDPOINT.to_owned(),
            optimism_rpc: None,
            kaia_endpoint: DEFAULT_KAIA_ENDPOINT.to_owned(),
            kaia_rpc: None,
            soneium_endpoint: DEFAULT_SONEIUM_ENDPOINT.to_owned(),
            soneium_rpc: None,
            monad_endpoint: DEFAULT_MONAD_ENDPOINT.to_owned(),
            monad_rpc: None,
            hyperliquid_endpoint: DEFAULT_HYPERLIQUID_ENDPOINT.to_owned(),
            hyperliquid_rpc: None,
            arc_endpoint: DEFAULT_ARC_ENDPOINT.to_owned(),
            arc_rpc: None,
            robinhood_endpoint: DEFAULT_ROBINHOOD_ENDPOINT.to_owned(),
            robinhood_rpc: None,
            near_endpoint: DEFAULT_NEAR_ENDPOINT.to_owned(),
            near_rpc: None,
            tron_endpoint: DEFAULT_TRON_ENDPOINT.to_owned(),
            tron_rpc: None,
            tron_http: None,
            sui_endpoint: DEFAULT_SUI_ENDPOINT.to_owned(),
            sui_grpc_web: None,
        }
    }

    /// Starts a keyless configuration for one or more direct RPC endpoints.
    ///
    /// Construction succeeds before an override is attached so callers can
    /// build a configuration fluently. [`crate::ErpcClient::new`] rejects it
    /// when no valid direct endpoint is configured.
    #[must_use]
    pub fn for_rpc() -> Self {
        Self::new(String::new())
    }

    /// Returns the API key without placing it in debug output.
    #[must_use]
    pub fn api_key(&self) -> &str {
        &self.api_key
    }
}
