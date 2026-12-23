//! Calls the RPC endpoint of the source chain that the caller configured.

use std::time::Duration;

use reqwest::{Client, Response, header::HeaderValue, redirect::Policy};
use serde_json::Value;
use tokio_util::sync::CancellationToken;
use url::Url;

use super::{
    encoding::local_error,
    types::{ETHEREUM_CHAIN_ID, MAX_RESPONSE_BYTES},
};
use crate::{
    RpcEndpointConfig,
    bridge::{
        BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2BridgeClient, object_value,
        parse_provider_response,
    },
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

async fn read_source_rpc_body(mut response: Response) -> BridgeResult<String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| local_error(BridgeErrorCode::SourceRpcTransport))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))
}

pub(super) async fn fetch_rpc_result(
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
    let http = Client::builder()
        .redirect(Policy::none())
        .build()
        .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    let mut request = http
        .post(endpoint_url)
        .header(
            reqwest::header::ACCEPT,
            HeaderValue::from_static("application/json"),
        )
        .header(
            reqwest::header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )
        .body(body);
    for (name, value) in &endpoint.headers {
        let name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
        let value = HeaderValue::from_str(value)
            .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
        request = request.header(name, value);
    }
    let operation = async {
        let response = request
            .send()
            .await
            .map_err(|_| local_error(BridgeErrorCode::SourceRpcTransport))?;
        if !(200..300).contains(&response.status().as_u16()) {
            return Err(local_error(BridgeErrorCode::SourceRpcTransport));
        }
        let body = read_source_rpc_body(response).await?;
        let parsed = parse_provider_response(body)
            .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
        if object_value(&parsed.root, "jsonrpc") != Some(&Value::String("2.0".to_owned()))
            || object_value(&parsed.root, "id") != Some(&Value::Number(1.into()))
            || object_value(&parsed.root, "version").is_some()
            || object_value(&parsed.root, "error").is_some()
        {
            return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
        }
        object_value(&parsed.root, "result")
            .cloned()
            .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))
    };
    let timed = tokio::time::timeout(timeout, operation);
    if let Some(cancellation) = cancellation {
        tokio::select! {
            biased;
            () = cancellation.cancelled() => Err(local_error(BridgeErrorCode::Aborted)),
            result = timed => result.map_err(|_| local_error(BridgeErrorCode::Timeout))?,
        }
    } else {
        timed
            .await
            .map_err(|_| local_error(BridgeErrorCode::Timeout))?
    }
}
