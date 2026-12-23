//! Fetches the swap on the source chain.

use std::time::Duration;

use reqwest::{Client, Response, header::HeaderValue, redirect::Policy};
use serde_json::Value;
use tokio_util::sync::CancellationToken;
use url::Url;

use super::{
    address::find_program_address,
    encoding::{hex_to_bytes, local_error, write_u16_le},
    types::{
        DEFAULT_SOURCE_SWAP_ENDPOINT, ETHEREUM_CHAIN_ID, ETHEREUM_FORWARDER_PROVIDER,
        MAX_RESPONSE_BYTES, MAYAN_ORACLE_SDK_VERSION, ParsedLocalQuote, SOLANA_SWIFT_PROGRAM,
    },
};
use crate::bridge::{
    BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2Quote, parse_provider_response,
};

fn local_endpoint(value: &str, code: BridgeErrorCode) -> BridgeResult<Url> {
    if value.is_empty() || value.trim() != value || value.contains('#') {
        return Err(local_error(code));
    }
    let endpoint = Url::parse(value).map_err(|_| local_error(code))?;
    if !endpoint.username().is_empty() || endpoint.password().is_some() {
        return Err(local_error(code));
    }
    if endpoint.query().is_some() || endpoint.fragment().is_some() {
        return Err(local_error(code));
    }
    let host = endpoint.host_str().unwrap_or_default();
    if endpoint.scheme() != "https"
        && !(endpoint.scheme() == "http"
            && matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "::1"))
    {
        return Err(local_error(code));
    }
    if host.is_empty() || endpoint.port().is_some_and(|port| port == 0) {
        return Err(local_error(code));
    }
    let mut endpoint = endpoint;
    let path = endpoint.path().trim_end_matches('/').to_owned();
    endpoint.set_path(if path.is_empty() { "/" } else { &path });
    Ok(endpoint)
}

fn source_swap_url(endpoint: &Url, chain: &str, params: &[(&str, String)]) -> BridgeResult<Url> {
    let mut url = endpoint.clone();
    let prefix = url.path().trim_end_matches('/');
    url.set_path(&format!("{prefix}/get-swap/{chain}"));
    {
        let mut query = url.query_pairs_mut();
        for (key, value) in params {
            query.append_pair(key, value);
        }
    }
    Ok(url)
}

async fn read_local_response_body(mut response: Response) -> BridgeResult<String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| local_error(BridgeErrorCode::ProviderTransport))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(local_error(BridgeErrorCode::ProviderInvalidResponse));
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| local_error(BridgeErrorCode::ProviderInvalidResponse))
}

pub(super) async fn fetch_source_swap(
    endpoint: Url,
    client_timeout: Duration,
    cancellation: Option<&CancellationToken>,
) -> BridgeResult<(String, Value)> {
    let client = Client::builder()
        .redirect(Policy::none())
        .build()
        .map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    let request = client.get(endpoint).header(
        reqwest::header::ACCEPT,
        HeaderValue::from_static("application/json"),
    );
    let operation = async {
        let response = request
            .send()
            .await
            .map_err(|_| local_error(BridgeErrorCode::ProviderTransport))?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            return Err(crate::bridge::bridge_error_status(
                BridgeErrorCode::ProviderHttp,
                status,
            ));
        }
        let text = read_local_response_body(response).await?;
        let parsed = parse_provider_response(text.clone())
            .map_err(|_| local_error(BridgeErrorCode::ProviderInvalidResponse))?;
        if !matches!(parsed.root.value, Value::Object(_)) {
            return Err(local_error(BridgeErrorCode::ProviderInvalidResponse));
        }
        Ok((text, parsed.root.value))
    };
    let timed = tokio::time::timeout(client_timeout, operation);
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

pub(super) fn build_source_swap_url(
    config: Option<&crate::bridge::MayanSwiftV2LocalBuildConfig>,
    quote: &MayanSwiftV2Quote,
    facts: &DirectionFacts,
    parsed: &ParsedLocalQuote,
    swapper_address: &str,
    order_hash: &str,
) -> BridgeResult<Url> {
    let endpoint = config
        .map(|config| config.source_swap_endpoint.as_str())
        .unwrap_or(DEFAULT_SOURCE_SWAP_ENDPOINT);
    let endpoint = local_endpoint(endpoint, BridgeErrorCode::LocalPlanInvalid)?;
    let raw_from_token = parsed
        .raw
        .as_object()
        .and_then(|value| value.get("fromToken"))
        .and_then(Value::as_object)
        .and_then(|value| value.get("contract"))
        .and_then(Value::as_str)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        source_swap_url(
            &endpoint,
            "evm",
            &[
                ("forwarderAddress", ETHEREUM_FORWARDER_PROVIDER.to_owned()),
                ("slippageBps", quote.slippage_bps.to_string()),
                ("fromToken", raw_from_token.to_owned()),
                ("middleToken", facts.source_usdc_address.to_owned()),
                ("chainName", facts.source_provider_chain_name.to_owned()),
                ("amountIn64", quote.amount_in.clone()),
                ("sdkVersion", MAYAN_ORACLE_SDK_VERSION.to_owned()),
            ],
        )
    } else {
        let order_hash_bytes =
            hex_to_bytes(order_hash).map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?;
        let state = find_program_address(
            &[b"STATE_SOURCE", &order_hash_bytes, &write_u16_le(2)],
            SOLANA_SWIFT_PROGRAM,
            BridgeErrorCode::LocalPlanInvalid,
        )?;
        let min_middle = parsed
            .raw
            .as_object()
            .and_then(|value| value.get("minMiddleAmount"));
        let min_middle = min_middle
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite())
            .map(|value| value.to_string())
            .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
        source_swap_url(
            &endpoint,
            "solana",
            &[
                ("minMiddleAmount", min_middle),
                ("middleToken", facts.source_usdc_address.to_owned()),
                ("userWallet", swapper_address.to_owned()),
                ("slippageBps", quote.slippage_bps.to_string()),
                ("fromToken", facts.source_token_address.to_owned()),
                ("amountIn64", quote.amount_in.clone()),
                ("depositMode", "SWIFT".to_owned()),
                ("fillMaxAccounts", "false".to_owned()),
                ("chainName", facts.source_provider_chain_name.to_owned()),
                ("userLedger", state),
                ("sdkVersion", MAYAN_ORACLE_SDK_VERSION.to_owned()),
            ],
        )
    }
}
