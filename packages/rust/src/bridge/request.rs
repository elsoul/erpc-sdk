//! Checks addresses, amounts, and requests before any network call.

use super::{
    capabilities::check_capability,
    capabilities_direction::{
        DirectionFacts, ETHEREUM_CHAIN_ID, SOLANA_CHAIN_ID, direction_facts,
        validate_catalog_direction,
    },
    errors::{BridgeErrorCode, BridgeResult, bridge_error},
    types::{MayanSwiftV2QuoteRequest, MayanSwiftV2StatusRequest},
};
use crate::shared::encoding::{
    canonical_uint64, decode_base58, is_hex_text, lowercase_evm_address,
};

pub(crate) fn normalize_evm_address(value: &str, code: BridgeErrorCode) -> BridgeResult<String> {
    lowercase_evm_address(value).ok_or_else(|| bridge_error(code))
}

/// Reads a canonical decimal number that is above zero and fits 64 bits.
pub(crate) fn positive_uint64(value: &str, code: BridgeErrorCode) -> BridgeResult<u64> {
    canonical_uint64(value)
        .filter(|parsed| *parsed > 0)
        .ok_or_else(|| bridge_error(code))
}

pub(super) fn validate_slippage(value: u64, code: BridgeErrorCode) -> BridgeResult<()> {
    if value > 500 {
        return Err(bridge_error(code));
    }
    Ok(())
}

/// Checks a quote request and returns the facts of its direction.
pub(super) fn validate_quote_request(
    request: &MayanSwiftV2QuoteRequest,
) -> BridgeResult<DirectionFacts> {
    positive_uint64(&request.amount_in, BridgeErrorCode::InvalidArgument)?;
    validate_slippage(request.slippage_bps, BridgeErrorCode::InvalidArgument)?;
    let facts = direction_facts(
        &request.source_chain_id,
        &request.destination_chain_id,
        &request.source_token_deployment_id,
        &request.destination_token_deployment_id,
    )?;
    validate_catalog_direction(&facts)?;
    check_capability(&facts)?;
    Ok(facts)
}

pub(super) fn normalize_chain_address(
    value: &str,
    chain_id: &str,
    code: BridgeErrorCode,
) -> BridgeResult<String> {
    if chain_id == ETHEREUM_CHAIN_ID {
        return normalize_evm_address(value, code);
    }
    decode_base58(value, 32).map_err(|()| bridge_error(code))?;
    Ok(value.to_owned())
}

pub(super) fn normalize_status_request(
    request: &MayanSwiftV2StatusRequest,
) -> BridgeResult<(MayanSwiftV2StatusRequest, String)> {
    if request.source_chain_id == ETHEREUM_CHAIN_ID {
        let source_transaction_hash = request.source_transaction_hash.as_str();
        if !is_hex_text(source_transaction_hash, 64) {
            return Err(bridge_error(BridgeErrorCode::InvalidArgument));
        }
        return Ok((
            request.clone(),
            source_transaction_hash.to_ascii_lowercase(),
        ));
    }
    if request.source_chain_id == SOLANA_CHAIN_ID {
        decode_base58(&request.source_transaction_hash, 64)
            .map_err(|()| bridge_error(BridgeErrorCode::InvalidArgument))?;
        return Ok((request.clone(), request.source_transaction_hash.clone()));
    }
    Err(bridge_error(BridgeErrorCode::UnsupportedRoute))
}
