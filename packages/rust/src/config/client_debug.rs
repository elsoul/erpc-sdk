//! Debug output of the client configuration, without credentials.

use std::fmt;

use super::{client::ErpcClientConfig, endpoints::RpcEndpointConfig, endpoints_url::debug_origin};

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
            .field("base_rpc", &self.base_rpc.as_ref().map(BaseRpcDebug))
            .field("arbitrum_endpoint", &debug_origin(&self.arbitrum_endpoint))
            .field(
                "arbitrum_rpc",
                &self.arbitrum_rpc.as_ref().map(ArbitrumRpcDebug),
            )
            .field("polygon_endpoint", &debug_origin(&self.polygon_endpoint))
            .field(
                "polygon_rpc",
                &self.polygon_rpc.as_ref().map(PolygonRpcDebug),
            )
            .field("bsc_endpoint", &debug_origin(&self.bsc_endpoint))
            .field("bsc_rpc", &self.bsc_rpc.as_ref().map(BscRpcDebug))
            .field("optimism_endpoint", &debug_origin(&self.optimism_endpoint))
            .field(
                "optimism_rpc",
                &self.optimism_rpc.as_ref().map(OptimismRpcDebug),
            )
            .field("kaia_endpoint", &debug_origin(&self.kaia_endpoint))
            .field("kaia_rpc", &self.kaia_rpc.as_ref().map(KaiaRpcDebug))
            .field("soneium_endpoint", &debug_origin(&self.soneium_endpoint))
            .field(
                "soneium_rpc",
                &self.soneium_rpc.as_ref().map(SoneiumRpcDebug),
            )
            .field("monad_endpoint", &debug_origin(&self.monad_endpoint))
            .field("monad_rpc", &self.monad_rpc.as_ref().map(MonadRpcDebug))
            .field(
                "hyperliquid_endpoint",
                &debug_origin(&self.hyperliquid_endpoint),
            )
            .field(
                "hyperliquid_rpc",
                &self.hyperliquid_rpc.as_ref().map(HyperliquidRpcDebug),
            )
            .field("arc_endpoint", &debug_origin(&self.arc_endpoint))
            .field("arc_rpc", &self.arc_rpc.as_ref().map(ArcRpcDebug))
            .field(
                "robinhood_endpoint",
                &debug_origin(&self.robinhood_endpoint),
            )
            .field(
                "robinhood_rpc",
                &self.robinhood_rpc.as_ref().map(RobinhoodRpcDebug),
            )
            .field("near_endpoint", &debug_origin(&self.near_endpoint))
            .field("near_rpc", &self.near_rpc.as_ref().map(NearRpcDebug))
            .field("tron_endpoint", &debug_origin(&self.tron_endpoint))
            .field("tron_rpc", &self.tron_rpc.as_ref().map(TronRpcDebug))
            .field("tron_http", &self.tron_http)
            .field("sui_endpoint", &debug_origin(&self.sui_endpoint))
            .field("sui_grpc_web", &self.sui_grpc_web)
            .field(
                "header_names",
                &self
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .field("timeout", &self.timeout)
            .finish()
    }
}

struct BaseRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for BaseRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("BaseRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct ArbitrumRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for ArbitrumRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ArbitrumRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct PolygonRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for PolygonRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("PolygonRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct BscRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for BscRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("BscRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct OptimismRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for OptimismRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("OptimismRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct KaiaRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for KaiaRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("KaiaRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct SoneiumRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for SoneiumRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("SoneiumRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct MonadRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for MonadRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("MonadRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct HyperliquidRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for HyperliquidRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("HyperliquidRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct ArcRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for ArcRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ArcRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct RobinhoodRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for RobinhoodRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("RobinhoodRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct NearRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for NearRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("NearRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

struct TronRpcDebug<'a>(&'a RpcEndpointConfig);

impl fmt::Debug for TronRpcDebug<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("TronRpcEndpointConfig")
            .field("origin", &debug_origin(&self.0.http_url))
            .field("has_websocket_url", &self.0.websocket_url.is_some())
            .field(
                "header_names",
                &self
                    .0
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}
