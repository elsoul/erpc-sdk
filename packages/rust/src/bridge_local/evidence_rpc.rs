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

/// A slot, a height, or an amount: an integer that every JSON reader holds exactly.
pub(super) fn safe_json_u64(value: Option<&Value>) -> BridgeResult<u64> {
    value
        .and_then(Value::as_u64)
        .filter(|number| *number <= 9_007_199_254_740_991)
        .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))
}

/// The answer of `getMultipleAccounts`: the slot it is from, and one value for each address. With
/// `first_bytes`, the node sends no more than these of the data of an account.
pub(super) async fn fetch_accounts(
    http: &reqwest::Client,
    endpoint: &RpcEndpointConfig,
    addresses: &[String],
    first_bytes: Option<usize>,
    minimum_slot: u64,
    timeout: Duration,
    cancellation: Option<&CancellationToken>,
) -> BridgeResult<(u64, Vec<Value>)> {
    let invalid = || local_error(BridgeErrorCode::SourceRpcInvalidResponse);
    let addresses_json = serde_json::to_string(addresses).map_err(|_| invalid())?;
    let slice = first_bytes.map_or_else(String::new, |length| {
        format!("\"dataSlice\":{{\"offset\":0,\"length\":{length}}},")
    });
    let params = format!(
        "[{addresses_json},{{\"encoding\":\"base64\",\"commitment\":\"confirmed\",{slice}\"minContextSlot\":{minimum_slot}}}]"
    );
    let mut result = fetch_rpc_result(
        http,
        endpoint,
        "getMultipleAccounts",
        &params,
        timeout,
        cancellation,
    )
    .await?;
    let slot = safe_json_u64(result.pointer("/context/slot"))?;
    let Some(Value::Array(values)) = result.get_mut("value").map(Value::take) else {
        return Err(invalid());
    };
    if slot < minimum_slot || values.len() != addresses.len() {
        return Err(invalid());
    }
    Ok((slot, values))
}
