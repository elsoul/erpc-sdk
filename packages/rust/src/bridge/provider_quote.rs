//! Reads the quotes the provider returns and checks each one against the request.

use serde_json::Value;

use super::{
    capabilities::{BridgeCapability, SOLANA_JUPITER_V6, expected_dependencies},
    capabilities_direction::{DirectionFacts, ETHEREUM_CHAIN_ID},
    client::MayanSwiftV2BridgeClient,
    errors::{BridgeErrorCode, BridgeResult, bridge_error},
    provider_quote_fields::{
        provider_address, provider_bool, provider_integer, provider_invalid, provider_string,
        provider_token, provider_uint64,
    },
    request::{normalize_evm_address, normalize_positive_uint64},
    strict_json::{JsonNode, ProviderResponse, object_value, required_node},
    types::{MayanSwiftV2Quote, MayanSwiftV2QuoteRequest, MayanSwiftV2SourceSwap},
};

pub(super) const MAX_RAW_QUOTE_BYTES: usize = 256 * 1024;
const MAX_QUOTES: usize = 16;

pub(super) fn quote_request_body(
    request: &MayanSwiftV2QuoteRequest,
    facts: &DirectionFacts,
) -> String {
    format!(
        "{{\"fromToken\":{},\"fromChain\":{},\"toToken\":{},\"toChain\":{},\"amountIn64\":{},\"slippageBps\":{},\"swift\":true,\"mctp\":false,\"fastMctp\":false,\"wormhole\":false,\"monoChain\":false,\"gasless\":false,\"fullList\":true,\"guaranteedOutput\":true,\"gasDrop\":0}}",
        serde_json::to_string(facts.source_token_address).expect("address serializes"),
        serde_json::to_string(facts.source_provider_chain_name).expect("chain serializes"),
        serde_json::to_string(facts.destination_token_address).expect("address serializes"),
        serde_json::to_string(facts.destination_provider_chain_name).expect("chain serializes"),
        serde_json::to_string(&request.amount_in).expect("amount serializes"),
        request.slippage_bps,
    )
}

pub(super) fn quote_provider_standard(facts: &DirectionFacts) -> &'static str {
    if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        "erc20"
    } else {
        "spl"
    }
}

pub(super) fn ensure_quote_deadline(
    deadline: &str,
    margin: u64,
    client: &MayanSwiftV2BridgeClient,
) -> BridgeResult<()> {
    let (_, deadline) = normalize_positive_uint64(deadline, BridgeErrorCode::QuoteExpired)?;
    let now = client.now_seconds()?;
    let minimum = now
        .checked_add(margin)
        .ok_or_else(|| bridge_error(BridgeErrorCode::QuoteExpired))?;
    if deadline < minimum {
        return Err(bridge_error(BridgeErrorCode::QuoteExpired));
    }
    Ok(())
}

pub(super) struct ValidatedProviderQuote {
    pub(super) quote: MayanSwiftV2Quote,
}

#[allow(clippy::too_many_lines)]
pub(super) fn validate_provider_quote(
    node: &JsonNode,
    response: &ProviderResponse,
    request: &MayanSwiftV2QuoteRequest,
    facts: &DirectionFacts,
    client: &MayanSwiftV2BridgeClient,
) -> BridgeResult<ValidatedProviderQuote> {
    if !matches!(node.value, Value::Object(_)) {
        return provider_invalid();
    }
    let raw = response
        .text
        .get(node.start..node.end)
        .ok_or_else(|| bridge_error(BridgeErrorCode::ProviderInvalidResponse))?;
    if raw.len() > MAX_RAW_QUOTE_BYTES {
        return provider_invalid();
    }
    if provider_string(node, "type", false)? != "SWIFT"
        || provider_string(node, "swiftVersion", false)? != "V2"
        || provider_bool(node, "gasless")?
    {
        return provider_invalid();
    }
    if provider_string(node, "fromChain", false)? != facts.source_provider_chain_name
        || provider_string(node, "toChain", false)? != facts.destination_provider_chain_name
        || provider_integer(node, "slippageBps")?
            != i64::try_from(request.slippage_bps).expect("bridge slippage is bounded")
        || provider_bool(node, "onlyBridging")?
    {
        return provider_invalid();
    }
    let effective_amount = provider_uint64(node, "effectiveAmountIn64", true)?;
    if effective_amount.0 != request.amount_in {
        return provider_invalid();
    }
    let expected_amount_out = provider_uint64(node, "expectedAmountOutBaseUnits", true)?;
    let minimum_amount_out = provider_uint64(node, "minAmountOutBaseUnits", true)?;
    let minimum_received = provider_uint64(node, "minReceivedBaseUnits", true)?;
    if minimum_amount_out.1 > expected_amount_out.1 || minimum_received.1 > minimum_amount_out.1 {
        return provider_invalid();
    }
    let deadline = provider_uint64(node, "deadline64", true)?;
    ensure_quote_deadline(
        &deadline.0,
        client.config.minimum_quote_validity_seconds,
        client,
    )?;

    let source_token = required_node(node, "fromToken")?;
    let destination_token = required_node(node, "toToken")?;
    provider_token(
        source_token,
        facts.source_token_address,
        if facts.source_chain_id == ETHEREUM_CHAIN_ID {
            "erc20"
        } else {
            "spl"
        },
        i64::from(facts.source_provider_chain_id),
        i64::from(facts.source_wormhole_chain_id),
        facts.source_token_mint,
        facts.source_token_name,
    )?;
    provider_token(
        destination_token,
        facts.destination_token_address,
        if facts.destination_chain_id == ETHEREUM_CHAIN_ID {
            "erc20"
        } else {
            "spl"
        },
        i64::from(facts.destination_provider_chain_id),
        i64::from(facts.destination_wormhole_chain_id),
        facts.destination_token_mint,
        facts.destination_token_name,
    )?;

    let provider_standard = quote_provider_standard(facts);
    provider_address(node, "swiftInputContract", facts.source_usdc_address)?;
    if provider_string(node, "swiftInputContractStandard", false)? != provider_standard
        || provider_integer(node, "swiftInputDecimals")? != 6
    {
        return provider_invalid();
    }
    provider_address(node, "swiftMayanContract", facts.swift_contract)?;

    let middle_node = required_node(node, "minMiddleAmount")?;
    if middle_node.raw_number.is_none()
        || !middle_node
            .value
            .as_number()
            .and_then(serde_json::Number::as_f64)
            .is_some_and(|value| value.is_finite() && value > 0.0)
    {
        return provider_invalid();
    }
    let provider_minimum_amount = middle_node
        .raw_number
        .clone()
        .ok_or_else(|| bridge_error(BridgeErrorCode::ProviderInvalidResponse))?;

    let (router_kind, router_address) = if !facts.source_swap_required {
        if let Some(value) = object_value(node, "evmSwapRouterAddress") {
            if !value.is_null() {
                return provider_invalid();
            }
        }
        (None, None)
    } else if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        (
            Some("provider-selected-evm".to_owned()),
            Some(normalize_evm_address(
                &provider_string(node, "evmSwapRouterAddress", false)?,
                BridgeErrorCode::ProviderInvalidResponse,
            )?),
        )
    } else {
        if let Some(value) = object_value(node, "evmSwapRouterAddress") {
            if !value.is_null() {
                return provider_invalid();
            }
        }
        (
            Some("jupiter-v6".to_owned()),
            Some(SOLANA_JUPITER_V6.to_owned()),
        )
    };
    let quote_id = provider_string(node, "quoteId", false)?;
    if !is_hex_text(&quote_id, 32) {
        return provider_invalid();
    }
    let signature = provider_string(node, "signature", false)?;
    if !is_hex_text(&signature, 130) {
        return provider_invalid();
    }
    Ok(ValidatedProviderQuote {
        quote: MayanSwiftV2Quote {
            quote_kind: "mayan-swift-v2".to_owned(),
            provider_id: "mayan-swift-v2".to_owned(),
            source_chain_id: request.source_chain_id.clone(),
            destination_chain_id: request.destination_chain_id.clone(),
            source_token_deployment_id: facts.source_token_deployment_id.to_owned(),
            destination_token_deployment_id: facts.destination_token_deployment_id.to_owned(),
            amount_in: effective_amount.0,
            expected_amount_out: expected_amount_out.0,
            minimum_amount_out: minimum_amount_out.0,
            minimum_received: minimum_received.0,
            deadline: deadline.0,
            slippage_bps: request.slippage_bps,
            quote_id: quote_id.to_ascii_lowercase(),
            provider_signature: signature.to_ascii_lowercase(),
            source_swap: MayanSwiftV2SourceSwap {
                required: facts.source_swap_required,
                input_token_deployment_id: if facts.source_swap_required {
                    facts.source_token_deployment_id.to_owned()
                } else {
                    facts.source_usdc_deployment_id.to_owned()
                },
                intermediate_token_deployment_id: facts.source_usdc_deployment_id.to_owned(),
                intermediate_token_address: facts.source_usdc_address.to_owned(),
                intermediate_token_standard: provider_standard.to_owned(),
                intermediate_token_decimals: 6,
                provider_minimum_amount,
                router_kind,
                router_address,
            },
            dependencies: expected_dependencies(facts),
            quote_verification: "provider-signed-not-locally-verified".to_owned(),
            raw_signed_quote_json: raw.to_owned(),
        },
    })
}

pub(super) fn is_hex_text(value: &str, digits: usize) -> bool {
    value.len() == digits + 2
        && value.as_bytes().first() == Some(&b'0')
        && value.as_bytes().get(1) == Some(&b'x')
        && value.as_bytes()[2..].iter().all(u8::is_ascii_hexdigit)
}

pub(super) fn quote_from_response(
    response: &ProviderResponse,
    request: &MayanSwiftV2QuoteRequest,
    facts: &DirectionFacts,
    capability: &BridgeCapability,
    client: &MayanSwiftV2BridgeClient,
) -> BridgeResult<Vec<MayanSwiftV2Quote>> {
    if !matches!(response.root.value, Value::Object(_))
        || object_value(&response.root, "success") != Some(&Value::Bool(true))
    {
        return provider_invalid();
    }
    let quotes = required_node(&response.root, "quotes")?;
    let Some(quote_nodes) = quotes.array_items.as_ref() else {
        return provider_invalid();
    };
    if quote_nodes.len() > MAX_QUOTES {
        return provider_invalid();
    }
    let mut selected = Vec::new();
    for quote_node in quote_nodes {
        if !matches!(quote_node.value, Value::Object(_)) {
            continue;
        }
        if object_value(quote_node, "type").and_then(Value::as_str) != Some("SWIFT")
            || object_value(quote_node, "swiftVersion").and_then(Value::as_str) != Some("V2")
            || object_value(quote_node, "gasless") != Some(&Value::Bool(false))
        {
            continue;
        }
        selected.push(validate_provider_quote(quote_node, response, request, facts, client)?.quote);
    }
    if selected.is_empty() {
        return Err(bridge_error(BridgeErrorCode::QuoteUnavailable));
    }
    let _ = capability;
    Ok(selected)
}
