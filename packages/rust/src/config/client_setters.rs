//! The `with_…` methods of the client configuration.

use std::time::Duration;

use super::{
    client::ErpcClientConfig,
    endpoints::{RpcEndpointConfig, SuiGrpcWebEndpointConfig},
};

impl ErpcClientConfig {
    /// Overrides the ERPC endpoint of Solana, Ethereum, and Bitcoin. The client sends the API key
    /// to this URL: for your own node, use [`with_solana_rpc`](Self::with_solana_rpc),
    /// [`with_ethereum_rpc`](Self::with_ethereum_rpc), or
    /// [`with_bitcoin_rpc`](Self::with_bitcoin_rpc).
    #[must_use]
    pub fn with_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.endpoint = endpoint.into();
        self
    }

    /// Overrides the Avalanche endpoint. The client sends the API key to this URL: for your own
    /// C-Chain node, use [`with_avalanche_rpc`](Self::with_avalanche_rpc).
    #[must_use]
    pub fn with_avalanche_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.avalanche_endpoint = endpoint.into();
        self
    }

    /// Overrides the account endpoint. The client sends the API key to this URL.
    #[must_use]
    pub fn with_account_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.account_endpoint = endpoint.into();
        self
    }

    /// Overrides the user endpoint. The client sends the API key to this URL.
    #[must_use]
    pub fn with_user_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.user_endpoint = endpoint.into();
        self
    }

    /// Adds an HTTP header after construction-time validation.
    #[must_use]
    pub fn with_header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    /// Overrides the request timeout.
    #[must_use]
    pub const fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// Selects a caller-owned Solana JSON-RPC endpoint.
    #[must_use]
    pub fn with_solana_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.solana_rpc = Some(endpoint.into());
        self
    }

    /// Selects a caller-owned Ethereum JSON-RPC endpoint.
    #[must_use]
    pub fn with_ethereum_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.ethereum_rpc = Some(endpoint.into());
        self
    }

    /// Selects a caller-owned Avalanche C-Chain JSON-RPC endpoint.
    #[must_use]
    pub fn with_avalanche_c_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.avalanche_c_rpc = Some(endpoint.into());
        self
    }

    /// Selects a caller-owned Avalanche C-Chain JSON-RPC endpoint.
    #[must_use]
    pub fn with_avalanche_rpc(self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.with_avalanche_c_rpc(endpoint)
    }

    /// Selects a caller-owned Bitcoin JSON-RPC endpoint.
    #[must_use]
    pub fn with_bitcoin_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.bitcoin_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted Base JSON-RPC endpoint. The client sends the API key to this URL: for
    /// your own node, use [`with_base_rpc`](Self::with_base_rpc).
    #[must_use]
    pub fn with_base_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.base_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned Base JSON-RPC endpoint.
    #[must_use]
    pub fn with_base_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.base_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted Arbitrum One JSON-RPC endpoint. The client sends the API key to this
    /// URL: for your own node, use [`with_arbitrum_rpc`](Self::with_arbitrum_rpc).
    #[must_use]
    pub fn with_arbitrum_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.arbitrum_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned Arbitrum One JSON-RPC endpoint.
    #[must_use]
    pub fn with_arbitrum_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.arbitrum_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted Polygon `PoS` mainnet JSON-RPC endpoint. The client sends the API key
    /// to this URL: for your own node, use [`with_polygon_rpc`](Self::with_polygon_rpc).
    #[must_use]
    pub fn with_polygon_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.polygon_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned Polygon `PoS` mainnet JSON-RPC endpoint.
    #[must_use]
    pub fn with_polygon_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.polygon_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted BNB Smart Chain mainnet JSON-RPC endpoint. The client sends the API
    /// key to this URL: for your own node, use [`with_bsc_rpc`](Self::with_bsc_rpc).
    #[must_use]
    pub fn with_bsc_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.bsc_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned BNB Smart Chain mainnet JSON-RPC endpoint.
    #[must_use]
    pub fn with_bsc_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.bsc_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted OP Mainnet JSON-RPC endpoint. The client sends the API key to this
    /// URL: for your own node, use [`with_optimism_rpc`](Self::with_optimism_rpc).
    #[must_use]
    pub fn with_optimism_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.optimism_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned OP Mainnet JSON-RPC endpoint.
    #[must_use]
    pub fn with_optimism_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.optimism_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted Kaia mainnet JSON-RPC endpoint. The client sends the API key to this
    /// URL: for your own node, use [`with_kaia_rpc`](Self::with_kaia_rpc).
    #[must_use]
    pub fn with_kaia_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.kaia_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned Kaia mainnet JSON-RPC endpoint.
    #[must_use]
    pub fn with_kaia_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.kaia_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted Soneium mainnet JSON-RPC endpoint. The client sends the API key to
    /// this URL: for your own node, use [`with_soneium_rpc`](Self::with_soneium_rpc).
    #[must_use]
    pub fn with_soneium_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.soneium_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned Soneium mainnet JSON-RPC endpoint.
    #[must_use]
    pub fn with_soneium_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.soneium_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted Monad mainnet JSON-RPC endpoint. The client sends the API key to this
    /// URL: for your own node, use [`with_monad_rpc`](Self::with_monad_rpc).
    #[must_use]
    pub fn with_monad_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.monad_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned Monad mainnet JSON-RPC endpoint.
    #[must_use]
    pub fn with_monad_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.monad_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted Hyperliquid `HyperEVM` mainnet JSON-RPC endpoint. The client sends the
    /// API key to this URL: for your own node, use
    /// [`with_hyperliquid_rpc`](Self::with_hyperliquid_rpc).
    #[must_use]
    pub fn with_hyperliquid_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.hyperliquid_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned Hyperliquid `HyperEVM` mainnet JSON-RPC endpoint.
    #[must_use]
    pub fn with_hyperliquid_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.hyperliquid_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted Arc mainnet JSON-RPC endpoint. The client sends the API key to this
    /// URL: for your own node, use [`with_arc_rpc`](Self::with_arc_rpc).
    #[must_use]
    pub fn with_arc_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.arc_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned Arc mainnet JSON-RPC endpoint.
    #[must_use]
    pub fn with_arc_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.arc_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted Robinhood Chain Public Mainnet JSON-RPC endpoint. The client sends the
    /// API key to this URL: for your own node, use
    /// [`with_robinhood_rpc`](Self::with_robinhood_rpc).
    #[must_use]
    pub fn with_robinhood_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.robinhood_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned Robinhood Chain Public Mainnet JSON-RPC endpoint.
    #[must_use]
    pub fn with_robinhood_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.robinhood_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted NEAR endpoint. The client sends the API key to this URL: for your own
    /// node, use [`with_near_rpc`](Self::with_near_rpc).
    #[must_use]
    pub fn with_near_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.near_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned NEAR JSON-RPC endpoint.
    #[must_use]
    pub fn with_near_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.near_rpc = Some(endpoint.into());
        self
    }

    /// Overrides the hosted TRON endpoint. The client sends the API key to this URL: for your own
    /// node, use [`with_tron_rpc`](Self::with_tron_rpc) and
    /// [`with_tron_http`](Self::with_tron_http).
    #[must_use]
    pub fn with_tron_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.tron_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned TRON JSON-RPC endpoint.
    #[must_use]
    pub fn with_tron_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.tron_rpc = Some(endpoint.into());
        self
    }

    /// Uses a caller-owned TRON HTTP API. `/wallet/...` and
    /// `/walletsolidity/...` are added to the path of its URL.
    #[must_use]
    pub fn with_tron_http(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.tron_http = Some(endpoint.into());
        self
    }

    /// Overrides the hosted Sui binary gRPC-Web endpoint. The client sends the API key to this
    /// URL: for your own node, use [`with_sui_grpc_web`](Self::with_sui_grpc_web).
    #[must_use]
    pub fn with_sui_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.sui_endpoint = endpoint.into();
        self
    }

    /// Selects a caller-owned Sui binary gRPC-Web endpoint.
    #[must_use]
    pub fn with_sui_grpc_web(mut self, endpoint: impl Into<SuiGrpcWebEndpointConfig>) -> Self {
        self.sui_grpc_web = Some(endpoint.into());
        self
    }
}
