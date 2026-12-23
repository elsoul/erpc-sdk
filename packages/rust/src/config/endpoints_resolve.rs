//! Checked endpoints, ready for a transport.

use std::str::FromStr;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use url::Url;

use super::{
    endpoints::{RpcEndpointConfig, SuiGrpcWebEndpointConfig},
    endpoints_redaction::{
        collect_path_values, collect_query_values, redaction_secrets_for_raw_headers,
    },
    endpoints_url::{direct_http_endpoint, direct_sui_endpoint, direct_websocket_endpoint},
};
use crate::{ErpcError, Result};

pub(crate) struct ResolvedRpcEndpoint {
    pub http_url: Url,
    pub websocket_url: Option<Url>,
    pub headers: HeaderMap,
    pub redaction_secrets: Vec<String>,
}

pub(crate) struct ResolvedSuiGrpcWebEndpoint {
    pub base_url: Url,
    pub headers: HeaderMap,
}

pub(super) fn resolve_rpc_endpoint(config: &RpcEndpointConfig) -> Result<ResolvedRpcEndpoint> {
    let http_url = direct_http_endpoint(&config.http_url)?;
    let websocket_url = config
        .websocket_url
        .as_deref()
        .map(direct_websocket_endpoint)
        .transpose()?;
    let headers = parse_headers(&config.headers)?;
    let mut redaction_secrets = redaction_secrets_for_raw_headers(&config.headers);
    for url in std::iter::once(&http_url).chain(&websocket_url) {
        collect_path_values(url, &mut redaction_secrets);
        collect_query_values(url, &mut redaction_secrets);
    }
    Ok(ResolvedRpcEndpoint {
        http_url,
        websocket_url,
        headers,
        redaction_secrets,
    })
}

/// Resolves the endpoint of a chain that has no subscriptions.
pub(super) fn resolve_http_only_endpoint(
    config: &RpcEndpointConfig,
    chain: &str,
) -> Result<ResolvedRpcEndpoint> {
    if config.websocket_url.is_some() {
        return Err(ErpcError::Config(format!(
            "{chain} is HTTP-only; websocket_url is not supported"
        )));
    }
    resolve_rpc_endpoint(config)
}

pub(super) fn resolve_sui_grpc_web_endpoint(
    config: &SuiGrpcWebEndpointConfig,
) -> Result<ResolvedSuiGrpcWebEndpoint> {
    let base_url = direct_sui_endpoint(&config.base_url)?;
    let headers = parse_headers(&config.headers)?;
    Ok(ResolvedSuiGrpcWebEndpoint { base_url, headers })
}

pub(crate) fn parse_headers(values: &[(String, String)]) -> Result<HeaderMap> {
    let mut headers = HeaderMap::new();
    for (name, value) in values {
        let name = HeaderName::from_str(name)
            .map_err(|_| ErpcError::Config("header name is invalid".to_owned()))?;
        let value = HeaderValue::from_str(value)
            .map_err(|_| ErpcError::Config("header value is invalid".to_owned()))?;
        headers.insert(name, value);
    }
    Ok(headers)
}
