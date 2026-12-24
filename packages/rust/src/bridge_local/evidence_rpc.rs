//! Calls the RPC endpoint of the source chain that the caller configured.

use std::{pin::pin, time::Duration};

use serde_json::Value;
use tokio_util::sync::CancellationToken;
use url::Url;

use super::{encoding::local_error, types::ETHEREUM_CHAIN_ID};
use crate::{
    RpcEndpointConfig,
    bridge::{
        BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2BridgeClient, interrupted,
        object_value, parse_provider_response, read_text,
    },
    config::parse_headers,
    shared::{http::json_headers, limits::limited},
};

pub(super) fn source_rpc_endpoint_config(
    client: &MayanSwiftV2BridgeClient,
    facts: &DirectionFacts,
) -> BridgeResult<RpcEndpointConfig> {
    let Some(local_build) = client.local_build_config() else {
        return Err(local_error(BridgeErrorCode::LocalRpcRequired));
    };
    if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        local_build
            .ethereum_rpc
            .clone()
            .ok_or_else(|| local_error(BridgeErrorCode::LocalRpcRequired))
    } else {
        local_build
            .solana_rpc
            .clone()
            .ok_or_else(|| local_error(BridgeErrorCode::LocalRpcRequired))
    }
}

fn rpc_endpoint_url(endpoint: &RpcEndpointConfig) -> BridgeResult<Url> {
    let mut url = Url::parse(&endpoint.http_url)
        .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    if url.path().is_empty() {
        url.set_path("/");
    }
    Ok(url)
}

pub(super) async fn fetch_rpc_result(
    http: &reqwest::Client,
    endpoint: &RpcEndpointConfig,
    method: &str,
    params: &str,
    timeout: Duration,
    cancellation: Option<&CancellationToken>,
) -> BridgeResult<Value> {
    if cancellation.is_some_and(CancellationToken::is_cancelled) {
        return Err(local_error(BridgeErrorCode::Aborted));
    }
    let endpoint_url = rpc_endpoint_url(endpoint)?;
    let body = format!(
        "{{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":{method},\"params\":{params}}}",
        method = serde_json::to_string(method)
            .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?,
    );
    let headers = parse_headers(&endpoint.headers)
        .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    let request = http
        .post(endpoint_url)
        .headers(json_headers(headers))
        .body(body);
    let operation = async {
        let response = request
            .send()
            .await
            .map_err(|_| local_error(BridgeErrorCode::SourceRpcTransport))?;
        if !(200..300).contains(&response.status().as_u16()) {
            return Err(local_error(BridgeErrorCode::SourceRpcTransport));
        }
        let body = read_text(
            response,
            BridgeErrorCode::SourceRpcTransport,
            BridgeErrorCode::SourceRpcInvalidResponse,
        )
        .await?;
        let parsed = parse_provider_response(body)
            .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
        if object_value(&parsed.root, "jsonrpc") != Some(&Value::String("2.0".to_owned()))
            || object_value(&parsed.root, "id") != Some(&Value::Number(1.into()))
            || object_value(&parsed.root, "error").is_some_and(|error| !error.is_null())
        {
            return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
        }
        object_value(&parsed.root, "result")
            .cloned()
            .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))
    };
    limited(timeout, cancellation, pin!(operation))
        .await
        .map_err(interrupted)?
}
