//! Checks addresses, amounts, and requests before any network call.

use super::{
    capabilities::{BridgeCapability, find_capability},
    capabilities_direction::{
        DirectionFacts, ETHEREUM_CHAIN_ID, SOLANA_CHAIN_ID, direction_facts,
        validate_catalog_direction,
    },
    client::MayanSwiftV2BridgeClient,
    errors::{BridgeErrorCode, BridgeResult, bridge_error},
    types::{MayanSwiftV2QuoteRequest, MayanSwiftV2StatusRequest},
    wire::decode_base58,
};

const UINT64_DECIMAL_MAX_LENGTH: usize = 20;
const UINT64_MAX: u128 = u64::MAX as u128;

pub(crate) fn is_evm_address(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 42
        && bytes[0] == b'0'
        && bytes[1] == b'x'
        && bytes[2..].iter().all(u8::is_ascii_hexdigit)
}

fn is_zero_evm_address(value: &str) -> bool {
    is_evm_address(value) && value[2..].bytes().all(|byte| byte == b'0')
}

pub(crate) fn normalize_evm_address(value: &str, code: BridgeErrorCode) -> BridgeResult<String> {
    if !is_evm_address(value) || is_zero_evm_address(value) {
        return Err(bridge_error(code));
    }
    Ok(format!("0x{}", value[2..].to_ascii_lowercase()))
}

pub(crate) fn normalize_positive_uint64(
    value: &str,
    code: BridgeErrorCode,
) -> BridgeResult<(String, u64)> {
    if value.is_empty()
        || value.len() > UINT64_DECIMAL_MAX_LENGTH
        || !value.bytes().all(|byte| byte.is_ascii_digit())
        || (value.len() > 1 && value.as_bytes()[0] == b'0')
    {
        return Err(bridge_error(code));
    }
    let parsed = value.parse::<u128>().map_err(|_| bridge_error(code))?;
    if parsed == 0 || parsed > UINT64_MAX {
        return Err(bridge_error(code));
    }
    Ok((
        value.to_owned(),
        u64::try_from(parsed).map_err(|_| bridge_error(code))?,
    ))
}

pub(super) fn normalize_canonical_uint64(
    value: &str,
    code: BridgeErrorCode,
) -> BridgeResult<(String, u64)> {
    if value.is_empty()
        || value.len() > UINT64_DECIMAL_MAX_LENGTH
        || !value.bytes().all(|byte| byte.is_ascii_digit())
        || (value.len() > 1 && value.as_bytes()[0] == b'0')
    {
        return Err(bridge_error(code));
    }
    let parsed = value.parse::<u128>().map_err(|_| bridge_error(code))?;
    if parsed > UINT64_MAX {
        return Err(bridge_error(code));
    }
    Ok((
        value.to_owned(),
        u64::try_from(parsed).map_err(|_| bridge_error(code))?,
    ))
}

pub(super) fn normalize_slippage(value: u64, code: BridgeErrorCode) -> BridgeResult<u64> {
    if value > 500 {
        return Err(bridge_error(code));
    }
    Ok(value)
}

pub(super) fn normalize_quote_request(
    request: &MayanSwiftV2QuoteRequest,
    _client: &MayanSwiftV2BridgeClient,
) -> BridgeResult<(MayanSwiftV2QuoteRequest, DirectionFacts, BridgeCapability)> {
    let (amount_in, _) =
        normalize_positive_uint64(&request.amount_in, BridgeErrorCode::InvalidArgument)?;
    let slippage_bps = normalize_slippage(request.slippage_bps, BridgeErrorCode::InvalidArgument)?;
    let facts = direction_facts(
        &request.source_chain_id,
        &request.destination_chain_id,
        &request.source_token_deployment_id,
        &request.destination_token_deployment_id,
    )?;
    validate_catalog_direction(&facts)?;
    let capability = find_capability(&facts)?;
    Ok((
        MayanSwiftV2QuoteRequest {
            source_chain_id: request.source_chain_id.clone(),
            destination_chain_id: request.destination_chain_id.clone(),
            source_token_deployment_id: request.source_token_deployment_id.clone(),
            destination_token_deployment_id: request.destination_token_deployment_id.clone(),
            amount_in,
            slippage_bps,
        },
        facts,
        capability,
    ))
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
        if !is_evm_hash(source_transaction_hash) {
            return Err(bridge_error(BridgeErrorCode::InvalidArgument));
        }
        return Ok((
            request.clone(),
            format!("0x{}", source_transaction_hash[2..].to_ascii_lowercase()),
        ));
    }
    if request.source_chain_id == SOLANA_CHAIN_ID {
        decode_base58(&request.source_transaction_hash, 64)
            .map_err(|()| bridge_error(BridgeErrorCode::InvalidArgument))?;
        return Ok((request.clone(), request.source_transaction_hash.clone()));
    }
    Err(bridge_error(BridgeErrorCode::UnsupportedRoute))
}

fn is_evm_hash(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 66
        && bytes[0] == b'0'
        && bytes[1] == b'x'
        && bytes[2..].iter().all(u8::is_ascii_hexdigit)
}
