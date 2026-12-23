//! Checks a quote that comes back from the caller before a build.

use super::{
    capabilities::{SOLANA_JUPITER_V6, expected_dependencies},
    capabilities_direction::{DirectionFacts, ETHEREUM_CHAIN_ID, direction_facts},
    client::MayanSwiftV2BridgeClient,
    errors::{BridgeErrorCode, BridgeResult, bridge_error},
    provider_quote::{MAX_RAW_QUOTE_BYTES, provider_token_standard, validate_provider_quote},
    request::{normalize_evm_address, positive_uint64, validate_slippage},
    strict_json::parse_provider_response,
    types::{MayanSwiftV2Quote, MayanSwiftV2QuoteRequest, MayanSwiftV2SourceSwap},
};
use crate::shared::encoding::is_hex_text;

/// The request that a quote answers.
pub(crate) fn request_of_quote(quote: &MayanSwiftV2Quote) -> MayanSwiftV2QuoteRequest {
    MayanSwiftV2QuoteRequest {
        source_chain_id: quote.source_chain_id.clone(),
        destination_chain_id: quote.destination_chain_id.clone(),
        source_token_deployment_id: quote.source_token_deployment_id.clone(),
        destination_token_deployment_id: quote.destination_token_deployment_id.clone(),
        amount_in: quote.amount_in.clone(),
        slippage_bps: quote.slippage_bps,
    }
}

#[allow(clippy::too_many_lines)]
pub(crate) fn validate_normalized_quote_shape(
    quote: &MayanSwiftV2Quote,
) -> BridgeResult<(MayanSwiftV2Quote, DirectionFacts)> {
    if quote.quote_kind != "mayan-swift-v2"
        || quote.provider_id != "mayan-swift-v2"
        || quote.quote_verification != "provider-signed-not-locally-verified"
    {
        return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
    }
    let facts = direction_facts(
        &quote.source_chain_id,
        &quote.destination_chain_id,
        &quote.source_token_deployment_id,
        &quote.destination_token_deployment_id,
    )
    .map_err(|_| bridge_error(BridgeErrorCode::QuoteMismatch))?;
    positive_uint64(&quote.amount_in, BridgeErrorCode::QuoteMismatch)?;
    let expected_amount_out =
        positive_uint64(&quote.expected_amount_out, BridgeErrorCode::QuoteMismatch)?;
    let minimum_amount_out =
        positive_uint64(&quote.minimum_amount_out, BridgeErrorCode::QuoteMismatch)?;
    let minimum_received =
        positive_uint64(&quote.minimum_received, BridgeErrorCode::QuoteMismatch)?;
    if minimum_amount_out > expected_amount_out || minimum_received > minimum_amount_out {
        return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
    }
    positive_uint64(&quote.deadline, BridgeErrorCode::QuoteMismatch)?;
    validate_slippage(quote.slippage_bps, BridgeErrorCode::QuoteMismatch)?;
    if !is_hex_text(&quote.quote_id, 32) || !is_hex_text(&quote.provider_signature, 130) {
        return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
    }
    let source_swap = &quote.source_swap;
    let provider_standard = provider_token_standard(facts.source_chain_id);
    if source_swap.required != facts.source_swap_required
        || source_swap.input_token_deployment_id
            != if facts.source_swap_required {
                facts.source_token_deployment_id
            } else {
                facts.source_usdc_deployment_id
            }
        || source_swap.intermediate_token_deployment_id != facts.source_usdc_deployment_id
        || source_swap.intermediate_token_address != facts.source_usdc_address
        || source_swap.intermediate_token_standard != provider_standard
        || source_swap.intermediate_token_decimals != 6
        || source_swap.provider_minimum_amount.is_empty()
    {
        return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
    }
    let (router_kind, router_address) = if !facts.source_swap_required {
        if source_swap.router_kind.is_some() || source_swap.router_address.is_some() {
            return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
        }
        (None, None)
    } else if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        if source_swap.router_kind.as_deref() != Some("provider-selected-evm") {
            return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
        }
        (
            Some("provider-selected-evm".to_owned()),
            Some(normalize_evm_address(
                source_swap.router_address.as_deref().unwrap_or_default(),
                BridgeErrorCode::QuoteMismatch,
            )?),
        )
    } else {
        if source_swap.router_kind.as_deref() != Some("jupiter-v6")
            || source_swap.router_address.as_deref() != Some(SOLANA_JUPITER_V6)
        {
            return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
        }
        (
            Some("jupiter-v6".to_owned()),
            Some(SOLANA_JUPITER_V6.to_owned()),
        )
    };
    if quote.dependencies != expected_dependencies(&facts) {
        return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
    }
    if quote.raw_signed_quote_json.is_empty()
        || quote.raw_signed_quote_json.len() > MAX_RAW_QUOTE_BYTES
    {
        return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
    }
    let normalized = MayanSwiftV2Quote {
        quote_kind: "mayan-swift-v2".to_owned(),
        provider_id: "mayan-swift-v2".to_owned(),
        source_chain_id: quote.source_chain_id.clone(),
        destination_chain_id: quote.destination_chain_id.clone(),
        source_token_deployment_id: facts.source_token_deployment_id.to_owned(),
        destination_token_deployment_id: facts.destination_token_deployment_id.to_owned(),
        amount_in: quote.amount_in.clone(),
        expected_amount_out: quote.expected_amount_out.clone(),
        minimum_amount_out: quote.minimum_amount_out.clone(),
        minimum_received: quote.minimum_received.clone(),
        deadline: quote.deadline.clone(),
        slippage_bps: quote.slippage_bps,
        quote_id: quote.quote_id.to_ascii_lowercase(),
        provider_signature: quote.provider_signature.to_ascii_lowercase(),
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
            provider_minimum_amount: quote.source_swap.provider_minimum_amount.clone(),
            router_kind,
            router_address,
        },
        dependencies: expected_dependencies(&facts),
        quote_verification: "provider-signed-not-locally-verified".to_owned(),
        raw_signed_quote_json: quote.raw_signed_quote_json.clone(),
    };
    Ok((normalized, facts))
}

pub(crate) fn validate_raw_quote_for_build(
    quote: &MayanSwiftV2Quote,
    request: &MayanSwiftV2QuoteRequest,
    facts: &DirectionFacts,
    client: &MayanSwiftV2BridgeClient,
) -> BridgeResult<MayanSwiftV2Quote> {
    let (normalized, _) = validate_normalized_quote_shape(quote)?;
    if normalized.source_chain_id != request.source_chain_id
        || normalized.destination_chain_id != request.destination_chain_id
        || normalized.amount_in != request.amount_in
        || normalized.slippage_bps != request.slippage_bps
    {
        return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
    }
    let response = parse_provider_response(quote.raw_signed_quote_json.clone())
        .map_err(|_| bridge_error(BridgeErrorCode::QuoteMismatch))?;
    if response.root.start != 0 || response.root.end != response.text.len() {
        return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
    }
    let validated = match validate_provider_quote(&response.root, &response, request, facts, client)
    {
        Ok(value) => value,
        Err(error) if error.code() == BridgeErrorCode::QuoteExpired => return Err(error),
        Err(_) => return Err(bridge_error(BridgeErrorCode::QuoteMismatch)),
    };
    if validated != normalized {
        return Err(bridge_error(BridgeErrorCode::QuoteMismatch));
    }
    Ok(normalized)
}
