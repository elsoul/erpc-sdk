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
            return Err(ErpcError::Config(
                "api_key must not be empty; create an RPC key at \
                 https://dashboard.erpc.global/en/user/settings/rpc-keys, or set the endpoint of \
                 your own node, such as solana_rpc"
                    .to_owned(),
            ));
        }
        if config.timeout.is_zero() {
            return Err(ErpcError::Config("timeout must be positive".to_owned()));
        }
        let headers = parse_headers(&config.headers)?;
        // The caller sees the first mistake. One way out at the end takes less code
        // than one after each of the values.
        let mut mistake = None;
        let mut direct = |endpoint: &Option<RpcEndpointConfig>, http_only: Option<&str>| {
            let endpoint = endpoint.as_ref()?;
            let resolved = match http_only {
                Some(chain) => resolve_http_only_endpoint(endpoint, chain),
                None => resolve_rpc_endpoint(endpoint),
            };
            keep(&mut mistake, resolved)
        };
        let solana_rpc = direct(&config.solana_rpc, None);
        let ethereum_rpc = direct(&config.ethereum_rpc, None);
        let avalanche_rpc = direct(&config.avalanche_c_rpc, None);
        let bitcoin_rpc = direct(&config.bitcoin_rpc, Some("bitcoin RPC"));
        let base_rpc = direct(&config.base_rpc, None);
        let arbitrum_rpc = direct(&config.arbitrum_rpc, Some("Arbitrum RPC"));
        let polygon_rpc = direct(&config.polygon_rpc, Some("Polygon RPC"));
        let bsc_rpc = direct(&config.bsc_rpc, Some("BSC RPC"));
        let optimism_rpc = direct(&config.optimism_rpc, Some("Optimism RPC"));
        let kaia_rpc = direct(&config.kaia_rpc, Some("Kaia RPC"));
        let soneium_rpc = direct(&config.soneium_rpc, Some("Soneium RPC"));
        let monad_rpc = direct(&config.monad_rpc, Some("Monad RPC"));
        let hyperliquid_rpc = direct(&config.hyperliquid_rpc, Some("Hyperliquid RPC"));
        let arc_rpc = direct(&config.arc_rpc, Some("Arc RPC"));
        let robinhood_rpc = direct(&config.robinhood_rpc, Some("Robinhood RPC"));
        let near_rpc = direct(&config.near_rpc, Some("NEAR RPC"));
        let tron_rpc = direct(&config.tron_rpc, Some("TRON"));
        let tron_http = direct(&config.tron_http, Some("TRON"));
        let sui_grpc_web = config
            .sui_grpc_web
            .as_ref()
            .and_then(|endpoint| keep(&mut mistake, resolve_sui_grpc_web_endpoint(endpoint)));
        let mut hosted =
            |value: &str| keep(&mut mistake, endpoint(value, false)).unwrap_or_else(no_endpoint);
        let resolved = Self {
            api_key: (!api_key.is_empty()).then_some(api_key),
            endpoint: hosted(&config.endpoint),
            avalanche_endpoint: hosted(&config.avalanche_endpoint),
            account_endpoint: hosted(&config.account_endpoint),
            user_endpoint: hosted(&config.user_endpoint),
            headers,
            timeout: config.timeout,
            solana_rpc,
            ethereum_rpc,
            avalanche_c_rpc: avalanche_rpc,
            bitcoin_rpc,
            base_endpoint: hosted(&config.base_endpoint),
            base_rpc,
            arbitrum_endpoint: hosted(&config.arbitrum_endpoint),
            arbitrum_rpc,
            polygon_endpoint: hosted(&config.polygon_endpoint),
            polygon_rpc,
            bsc_endpoint: hosted(&config.bsc_endpoint),
            bsc_rpc,
            optimism_endpoint: hosted(&config.optimism_endpoint),
            optimism_rpc,
            kaia_endpoint: hosted(&config.kaia_endpoint),
            kaia_rpc,
            soneium_endpoint: hosted(&config.soneium_endpoint),
            soneium_rpc,
            monad_endpoint: hosted(&config.monad_endpoint),
            monad_rpc,
            hyperliquid_endpoint: hosted(&config.hyperliquid_endpoint),
            hyperliquid_rpc,
            arc_endpoint: hosted(&config.arc_endpoint),
            arc_rpc,
            robinhood_endpoint: hosted(&config.robinhood_endpoint),
            robinhood_rpc,
            near_endpoint: hosted(&config.near_endpoint),
            near_rpc,
            tron_endpoint: hosted(&config.tron_endpoint),
            tron_rpc,
            tron_http,
            sui_endpoint: keep(
                &mut mistake,
                resolve_sui_hosted_endpoint(&config.sui_endpoint),
            )
            .unwrap_or_else(no_endpoint),
            sui_grpc_web,
        };
        mistake.map_or(Ok(resolved), Err)
    }
}

/// Returns a checked value, or keeps the first mistake.
fn keep<T>(mistake: &mut Option<ErpcError>, checked: Result<T>) -> Option<T> {
    checked.map_err(|error| mistake.get_or_insert(error)).ok()
}

/// Stands in for an endpoint that is a mistake, until the mistake is returned.
fn no_endpoint() -> Url {
    Url::parse("http://127.0.0.1/").expect("static endpoint")
}

impl ResolvedErpcClientConfig {
    /// The client of every request. It returns a redirect answer as it is.
    pub fn http_client() -> Result<reqwest::Client> {
        http_client().map_err(|_| ErpcError::Config("unable to create HTTP client".to_owned()))
    }
}
