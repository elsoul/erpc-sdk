//! Debug output of the client configuration, without credentials.

use std::fmt;

use super::{
    client::ErpcClientConfig, endpoints::RpcEndpointConfig, endpoints_redaction::header_names,
    endpoints_url::debug_origin,
};

impl fmt::Debug for ErpcClientConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ErpcClientConfig")
            .field("api_key", &"[REDACTED]")
            .field("endpoint", &debug_origin(&self.endpoint))
            .field(
                "avalanche_endpoint",
                &debug_origin(&self.avalanche_endpoint),
            )
            .field("account_endpoint", &debug_origin(&self.account_endpoint))
            .field("user_endpoint", &debug_origin(&self.user_endpoint))
            .field("solana_rpc", &self.solana_rpc)
            .field("ethereum_rpc", &self.ethereum_rpc)
            .field("avalanche_c_rpc", &self.avalanche_c_rpc)
            .field("bitcoin_rpc", &self.bitcoin_rpc)
            .field("base_endpoint", &debug_origin(&self.base_endpoint))
            .field(
                "base_rpc",
                &ChainRpcDebug::of("BaseRpcEndpointConfig", self.base_rpc.as_ref()),
            )
            .field("arbitrum_endpoint", &debug_origin(&self.arbitrum_endpoint))
            .field(
                "arbitrum_rpc",
                &ChainRpcDebug::of("ArbitrumRpcEndpointConfig", self.arbitrum_rpc.as_ref()),
            )
            .field("polygon_endpoint", &debug_origin(&self.polygon_endpoint))
            .field(
                "polygon_rpc",
                &ChainRpcDebug::of("PolygonRpcEndpointConfig", self.polygon_rpc.as_ref()),
            )
            .field("bsc_endpoint", &debug_origin(&self.bsc_endpoint))
            .field(
                "bsc_rpc",
                &ChainRpcDebug::of("BscRpcEndpointConfig", self.bsc_rpc.as_ref()),
            )
            .field("optimism_endpoint", &debug_origin(&self.optimism_endpoint))
            .field(
                "optimism_rpc",
                &ChainRpcDebug::of("OptimismRpcEndpointConfig", self.optimism_rpc.as_ref()),
            )
            .field("kaia_endpoint", &debug_origin(&self.kaia_endpoint))
            .field(
                "kaia_rpc",
                &ChainRpcDebug::of("KaiaRpcEndpointConfig", self.kaia_rpc.as_ref()),
            )
            .field("soneium_endpoint", &debug_origin(&self.soneium_endpoint))
            .field(
                "soneium_rpc",
                &ChainRpcDebug::of("SoneiumRpcEndpointConfig", self.soneium_rpc.as_ref()),
            )
            .field("monad_endpoint", &debug_origin(&self.monad_endpoint))
            .field(
                "monad_rpc",
                &ChainRpcDebug::of("MonadRpcEndpointConfig", self.monad_rpc.as_ref()),
            )
            .field(
                "hyperliquid_endpoint",
                &debug_origin(&self.hyperliquid_endpoint),
            )
            .field(
                "hyperliquid_rpc",
                &ChainRpcDebug::of(
                    "HyperliquidRpcEndpointConfig",
                    self.hyperliquid_rpc.as_ref(),
                ),
            )
            .field("arc_endpoint", &debug_origin(&self.arc_endpoint))
            .field(
                "arc_rpc",
                &ChainRpcDebug::of("ArcRpcEndpointConfig", self.arc_rpc.as_ref()),
            )
            .field(
                "robinhood_endpoint",
                &debug_origin(&self.robinhood_endpoint),
            )
            .field(
                "robinhood_rpc",
                &ChainRpcDebug::of("RobinhoodRpcEndpointConfig", self.robinhood_rpc.as_ref()),
            )
            .field("near_endpoint", &debug_origin(&self.near_endpoint))
            .field(
                "near_rpc",
                &ChainRpcDebug::of("NearRpcEndpointConfig", self.near_rpc.as_ref()),
            )
            .field("tron_endpoint", &debug_origin(&self.tron_endpoint))
            .field(
                "tron_rpc",
                &ChainRpcDebug::of("TronRpcEndpointConfig", self.tron_rpc.as_ref()),
            )
            .field("tron_http", &self.tron_http)
            .field("sui_endpoint", &debug_origin(&self.sui_endpoint))
            .field("sui_grpc_web", &self.sui_grpc_web)
            .field("header_names", &header_names(&self.headers))
            .field("timeout", &self.timeout)
            .finish()
    }
}

/// An endpoint that has only its origin in the debug output, under the name of
/// its chain.
struct ChainRpcDebug<'a>(&'static str, &'a RpcEndpointConfig);

impl<'a> ChainRpcDebug<'a> {
    fn of(name: &'static str, endpoint: Option<&'a RpcEndpointConfig>) -> Option<Self> {
        endpoint.map(|endpoint| Self(name, endpoint))
    }
}

impl fmt::Debug for ChainRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self(name, endpoint) = self;
        formatter
            .debug_struct(name)
            .field("origin", &debug_origin(&endpoint.http_url))
            .field("has_websocket_url", &endpoint.websocket_url.is_some())
            .field("header_names", &header_names(&endpoint.headers))
            .finish()
    }
}
