//! The checked client configuration, and the shared HTTP client.

use std::time::Duration;

use reqwest::header::HeaderMap;
use url::Url;

use super::{
    client::ErpcClientConfig,
    endpoints::RpcEndpointConfig,
    endpoints_resolve::{
        ResolvedRpcEndpoint, ResolvedSuiGrpcWebEndpoint, parse_headers, resolve_http_only_endpoint,
        resolve_rpc_endpoint, resolve_sui_grpc_web_endpoint,
    },
    endpoints_url::{endpoint, resolve_sui_hosted_endpoint},
};
use crate::{ErpcError, Result, shared::http::http_client};

pub(crate) struct ResolvedErpcClientConfig {
    pub api_key: Option<String>,
    pub endpoint: Url,
    pub avalanche_endpoint: Url,
    pub account_endpoint: Url,
    pub user_endpoint: Url,
    pub headers: HeaderMap,
    pub timeout: Duration,
    pub solana_rpc: Option<ResolvedRpcEndpoint>,
    pub ethereum_rpc: Option<ResolvedRpcEndpoint>,
    pub avalanche_c_rpc: Option<ResolvedRpcEndpoint>,
    pub bitcoin_rpc: Option<ResolvedRpcEndpoint>,
    pub base_endpoint: Url,
    pub base_rpc: Option<ResolvedRpcEndpoint>,
    pub arbitrum_endpoint: Url,
    pub arbitrum_rpc: Option<ResolvedRpcEndpoint>,
    pub polygon_endpoint: Url,
    pub polygon_rpc: Option<ResolvedRpcEndpoint>,
    pub bsc_endpoint: Url,
    pub bsc_rpc: Option<ResolvedRpcEndpoint>,
    pub optimism_endpoint: Url,
    pub optimism_rpc: Option<ResolvedRpcEndpoint>,
    pub kaia_endpoint: Url,
    pub kaia_rpc: Option<ResolvedRpcEndpoint>,
    pub soneium_endpoint: Url,
    pub soneium_rpc: Option<ResolvedRpcEndpoint>,
    pub monad_endpoint: Url,
    pub monad_rpc: Option<ResolvedRpcEndpoint>,
    pub hyperliquid_endpoint: Url,
    pub hyperliquid_rpc: Option<ResolvedRpcEndpoint>,
    pub arc_endpoint: Url,
    pub arc_rpc: Option<ResolvedRpcEndpoint>,
    pub robinhood_endpoint: Url,
    pub robinhood_rpc: Option<ResolvedRpcEndpoint>,
    pub near_endpoint: Url,
    pub near_rpc: Option<ResolvedRpcEndpoint>,
    pub tron_endpoint: Url,
    pub tron_rpc: Option<ResolvedRpcEndpoint>,
    pub tron_http: Option<ResolvedRpcEndpoint>,
    pub sui_endpoint: Url,
    pub sui_grpc_web: Option<ResolvedSuiGrpcWebEndpoint>,
}

impl TryFrom<ErpcClientConfig> for ResolvedErpcClientConfig {
    type Error = ErpcError;

    #[allow(clippy::too_many_lines)]
    fn try_from(config: ErpcClientConfig) -> Result<Self> {
        let api_key = config.api_key.trim().to_owned();
        if api_key.is_empty()
            && config.solana_rpc.is_none()
            && config.ethereum_rpc.is_none()
            && config.avalanche_c_rpc.is_none()
            && config.bitcoin_rpc.is_none()
            && config.base_rpc.is_none()
            && config.arbitrum_rpc.is_none()
            && config.polygon_rpc.is_none()
            && config.bsc_rpc.is_none()
            && config.optimism_rpc.is_none()
            && config.kaia_rpc.is_none()
            && config.soneium_rpc.is_none()
            && config.monad_rpc.is_none()
            && config.hyperliquid_rpc.is_none()
            && config.arc_rpc.is_none()
            && config.robinhood_rpc.is_none()
            && config.near_rpc.is_none()
            && config.tron_rpc.is_none()
            && config.tron_http.is_none()
            && config.sui_grpc_web.is_none()
        {
            return Err(ErpcError::Config("api_key must not be empty".to_owned()));
        }
        if config.timeout.is_zero() {
            return Err(ErpcError::Config("timeout must be positive".to_owned()));
        }
        let headers = parse_headers(&config.headers)?;
        let direct = |endpoint: &Option<RpcEndpointConfig>| {
            endpoint.as_ref().map(resolve_rpc_endpoint).transpose()
        };
        let http_only = |endpoint: &Option<RpcEndpointConfig>, chain| {
            endpoint
                .as_ref()
                .map(|endpoint| resolve_http_only_endpoint(endpoint, chain))
                .transpose()
        };
        let solana_rpc = direct(&config.solana_rpc)?;
        let ethereum_rpc = direct(&config.ethereum_rpc)?;
        let avalanche_rpc = direct(&config.avalanche_c_rpc)?;
        let bitcoin_rpc = http_only(&config.bitcoin_rpc, "bitcoin RPC")?;
        let base_rpc = direct(&config.base_rpc)?;
        let arbitrum_rpc = http_only(&config.arbitrum_rpc, "Arbitrum RPC")?;
        let polygon_rpc = http_only(&config.polygon_rpc, "Polygon RPC")?;
        let bsc_rpc = http_only(&config.bsc_rpc, "BSC RPC")?;
        let optimism_rpc = http_only(&config.optimism_rpc, "Optimism RPC")?;
        let kaia_rpc = http_only(&config.kaia_rpc, "Kaia RPC")?;
        let soneium_rpc = http_only(&config.soneium_rpc, "Soneium RPC")?;
        let monad_rpc = http_only(&config.monad_rpc, "Monad RPC")?;
        let hyperliquid_rpc = http_only(&config.hyperliquid_rpc, "Hyperliquid RPC")?;
        let arc_rpc = http_only(&config.arc_rpc, "Arc RPC")?;
        let robinhood_rpc = http_only(&config.robinhood_rpc, "Robinhood RPC")?;
        let near_rpc = http_only(&config.near_rpc, "NEAR RPC")?;
        let tron_rpc = http_only(&config.tron_rpc, "TRON")?;
        let tron_http = http_only(&config.tron_http, "TRON")?;
        let sui_grpc_web = config
            .sui_grpc_web
            .as_ref()
            .map(resolve_sui_grpc_web_endpoint)
            .transpose()?;
        Ok(Self {
            api_key: (!api_key.is_empty()).then_some(api_key),
            endpoint: endpoint(&config.endpoint, false)?,
            avalanche_endpoint: endpoint(&config.avalanche_endpoint, false)?,
            account_endpoint: endpoint(&config.account_endpoint, false)?,
            user_endpoint: endpoint(&config.user_endpoint, false)?,
            headers,
            timeout: config.timeout,
            solana_rpc,
            ethereum_rpc,
            avalanche_c_rpc: avalanche_rpc,
            bitcoin_rpc,
            base_endpoint: endpoint(&config.base_endpoint, false)?,
            base_rpc,
            arbitrum_endpoint: endpoint(&config.arbitrum_endpoint, false)?,
            arbitrum_rpc,
            polygon_endpoint: endpoint(&config.polygon_endpoint, false)?,
            polygon_rpc,
            bsc_endpoint: endpoint(&config.bsc_endpoint, false)?,
            bsc_rpc,
            optimism_endpoint: endpoint(&config.optimism_endpoint, false)?,
            optimism_rpc,
            kaia_endpoint: endpoint(&config.kaia_endpoint, false)?,
            kaia_rpc,
            soneium_endpoint: endpoint(&config.soneium_endpoint, false)?,
            soneium_rpc,
            monad_endpoint: endpoint(&config.monad_endpoint, false)?,
            monad_rpc,
            hyperliquid_endpoint: endpoint(&config.hyperliquid_endpoint, false)?,
            hyperliquid_rpc,
            arc_endpoint: endpoint(&config.arc_endpoint, false)?,
            arc_rpc,
            robinhood_endpoint: endpoint(&config.robinhood_endpoint, false)?,
            robinhood_rpc,
            near_endpoint: endpoint(&config.near_endpoint, false)?,
            near_rpc,
            tron_endpoint: endpoint(&config.tron_endpoint, false)?,
            tron_rpc,
            tron_http,
            sui_endpoint: resolve_sui_hosted_endpoint(&config.sui_endpoint)?,
            sui_grpc_web,
        })
    }
}

impl ResolvedErpcClientConfig {
    /// The client of every request. It returns a redirect answer as it is.
    pub fn http_client() -> Result<reqwest::Client> {
        http_client().map_err(|_| ErpcError::Config("unable to create HTTP client".to_owned()))
    }
}
