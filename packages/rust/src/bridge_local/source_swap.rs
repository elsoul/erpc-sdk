//! Fetches the swap on the source chain.

use std::{pin::pin, time::Duration};

use reqwest::header::HeaderValue;
use serde_json::Value;
use tokio_util::sync::CancellationToken;
use url::Url;

use super::{
    address::swift_state_address,
    encoding::local_error,
    types::{
        ETHEREUM_CHAIN_ID, ETHEREUM_FORWARDER_PROVIDER, MAYAN_ORACLE_SDK_VERSION, ParsedLocalQuote,
    },
};
use crate::{
    bridge::{
        BridgeErrorCode, BridgeResult, DEFAULT_SOURCE_SWAP_ENDPOINT, DirectionFacts,
        MayanSwiftV2Quote, interrupted, normalize_endpoint, parse_provider_response, read_text,
    },
    config::endpoint_with_path,
    shared::{http::http_client, limits::limited},
};

fn source_swap_url(endpoint: &Url, chain: &str, params: &[(&str, String)]) -> BridgeResult<Url> {
    let mut url = endpoint_with_path(endpoint, &format!("get-swap/{chain}"));
    {
        let mut query = url.query_pairs_mut();
        for (key, value) in params {
            query.append_pair(key, value);
        }
    }
    Ok(url)
}

pub(super) async fn fetch_source_swap(
    endpoint: Url,
    client_timeout: Duration,
    cancellation: Option<&CancellationToken>,
) -> BridgeResult<(String, Value)> {
    let client = http_client().map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?;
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
        let text = read_text(
            response,
            BridgeErrorCode::ProviderTransport,
            BridgeErrorCode::ProviderInvalidResponse,
        )
        .await?;
        let parsed = parse_provider_response(text.clone())
            .map_err(|_| local_error(BridgeErrorCode::ProviderInvalidResponse))?;
        if !matches!(parsed.root.value, Value::Object(_)) {
            return Err(local_error(BridgeErrorCode::ProviderInvalidResponse));
        }
        Ok((text, parsed.root.value))
    };
    limited(client_timeout, cancellation, pin!(operation))
        .await
        .map_err(interrupted)?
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
    let endpoint = normalize_endpoint(endpoint, BridgeErrorCode::LocalPlanInvalid)?;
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
        let state = swift_state_address(order_hash, BridgeErrorCode::LocalPlanInvalid)?;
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
