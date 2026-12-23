//! Checks the request and turns it into typed values before any network call.

use num_bigint::BigUint;

use super::{
    abi::{UINT256_DECIMAL_MAX_LENGTH, ensure_uint256, is_evm_address},
    capabilities::{SUPPORTED_QUOTE_ADAPTER, matches_supported_quote_capability},
    client::SwapClient,
    errors::{
        SwapExecutionError, SwapExecutionErrorCode, SwapExecutionResult, SwapQuoteErrorCode,
        SwapResult, domain_error, execution_domain_error,
    },
    state::now_seconds,
    types::{
        ExactInputQuoteRequest, NormalizedExecutionScalars, NormalizedFreshness, NormalizedRequest,
        PrepareExactInputSwapRequest, SwapFreshness,
    },
};
use crate::{
    dex_catalog::{DEX_CHAIN_IDS, get_dex_deployment, get_pool_definition},
    token_catalog::{TokenStandard, TokenStatus, get_token_deployment},
};

fn normalize_execution_address(value: &str) -> SwapExecutionResult<String> {
    if !is_evm_address(value) || value[2..].bytes().all(|byte| byte == b'0') {
        return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
    }
    Ok(format!("0x{}", value[2..].to_ascii_lowercase()))
}

pub(super) fn parse_execution_decimal(value: &str) -> SwapExecutionResult<BigUint> {
    if value.is_empty()
        || value.len() > UINT256_DECIMAL_MAX_LENGTH
        || !value.bytes().all(|byte| byte.is_ascii_digit())
        || (value.len() > 1 && value.as_bytes()[0] == b'0')
    {
        return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
    }
    let Some(parsed) = BigUint::parse_bytes(value.as_bytes(), 10) else {
        return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
    };
    if parsed == BigUint::default() {
        return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
    }
    if parsed.bits() > 256 {
        return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
    }
    Ok(parsed)
}

pub(super) fn normalize_execution_scalars(
    request: &PrepareExactInputSwapRequest,
    client: &SwapClient,
) -> SwapExecutionResult<NormalizedExecutionScalars> {
    let sender = normalize_execution_address(&request.sender)?;
    let recipient = normalize_execution_address(&request.recipient)?;
    if request.slippage_bps > 9_999 {
        return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
    }
    let deadline_value = parse_execution_decimal(&request.deadline)?;
    let now = BigUint::from(now_seconds(client).map_err(SwapExecutionError::from)?);
    if deadline_value <= now {
        return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
    }
    Ok(NormalizedExecutionScalars {
        sender,
        recipient,
        slippage_bps: request.slippage_bps,
        deadline: request.deadline.clone(),
        deadline_value,
    })
}

pub(super) fn quote_request_from_execution(
    request: &PrepareExactInputSwapRequest,
) -> ExactInputQuoteRequest {
    ExactInputQuoteRequest {
        chain_id: request.chain_id.clone(),
        pool_definition_id: request.pool_definition_id.clone(),
        input_token_deployment_id: request.input_token_deployment_id.clone(),
        output_token_deployment_id: request.output_token_deployment_id.clone(),
        amount_in: request.amount_in.clone(),
        freshness: request.freshness.clone(),
    }
}

pub(super) fn normalize_request(request: &ExactInputQuoteRequest) -> SwapResult<NormalizedRequest> {
    for value in [
        request.chain_id.as_str(),
        request.pool_definition_id.as_str(),
        request.input_token_deployment_id.as_str(),
        request.output_token_deployment_id.as_str(),
        request.amount_in.as_str(),
    ] {
        if value.is_empty() || value.trim() != value {
            return domain_error(SwapQuoteErrorCode::InvalidArgument);
        }
    }
    for value in [
        request.pool_definition_id.as_str(),
        request.input_token_deployment_id.as_str(),
        request.output_token_deployment_id.as_str(),
    ] {
        if !is_opaque_id(value) {
            return domain_error(SwapQuoteErrorCode::InvalidArgument);
        }
    }
    let freshness = normalize_freshness(request.freshness.as_ref())?;
    let amount_in = parse_canonical_decimal(&request.amount_in, true)?;

    if !is_known_chain(&request.chain_id) {
        return domain_error(SwapQuoteErrorCode::UnsupportedChain);
    }
    let Some(pool) = get_pool_definition(&request.pool_definition_id) else {
        return domain_error(SwapQuoteErrorCode::UnknownPool);
    };
    if pool.chain_id != request.chain_id {
        return domain_error(SwapQuoteErrorCode::ChainMismatch);
    }
    if pool.status != "active" {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    }
    let Some(dex) = get_dex_deployment(pool.dex_deployment_id) else {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    };
    if dex.status != "active" {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    }

    let Some(input) = get_token_deployment(&request.input_token_deployment_id) else {
        return domain_error(SwapQuoteErrorCode::UnknownToken);
    };
    let Some(output) = get_token_deployment(&request.output_token_deployment_id) else {
        return domain_error(SwapQuoteErrorCode::UnknownToken);
    };
    if input.chain_id != request.chain_id || output.chain_id != request.chain_id {
        return domain_error(SwapQuoteErrorCode::ChainMismatch);
    }
    for token in [input, output] {
        if token.status != TokenStatus::Active {
            return domain_error(SwapQuoteErrorCode::TokenNotActive);
        }
    }
    // Classic SPL records remain eligible for pair matching so lookup-only
    // Solana pools fail at the adapter gate without performing RPC.
    for token in [input, output] {
        if token.standard != TokenStandard::Erc20 && token.standard != TokenStandard::SplToken {
            return domain_error(SwapQuoteErrorCode::UnsupportedTokenStandard);
        }
    }
    if request.input_token_deployment_id == request.output_token_deployment_id {
        return domain_error(SwapQuoteErrorCode::PoolTokenMismatch);
    }
    let (wanted_left, wanted_right) = ordered_pair(
        &request.input_token_deployment_id,
        &request.output_token_deployment_id,
    );
    let (actual_left, actual_right) =
        ordered_pair(pool.token0_deployment_id, pool.token1_deployment_id);
    if wanted_left != actual_left || wanted_right != actual_right {
        return domain_error(SwapQuoteErrorCode::PoolTokenMismatch);
    }
    if pool.adapter.kind != SUPPORTED_QUOTE_ADAPTER || dex.adapter_kind != SUPPORTED_QUOTE_ADAPTER {
        return domain_error(SwapQuoteErrorCode::UnsupportedAdapter);
    }
    if input.standard != TokenStandard::Erc20 || output.standard != TokenStandard::Erc20 {
        return domain_error(SwapQuoteErrorCode::UnsupportedTokenStandard);
    }
    if !matches_supported_quote_capability(pool, dex, input, output) {
        return domain_error(SwapQuoteErrorCode::UnsupportedToken);
    }

    Ok(NormalizedRequest {
        request: request.clone(),
        amount_in,
        pool,
        dex,
        input,
        output,
        freshness,
    })
}

fn normalize_freshness(value: Option<&SwapFreshness>) -> SwapResult<NormalizedFreshness> {
    let defaults = (120, 3, 5);
    let values = (
        value
            .and_then(|freshness| freshness.max_block_age_seconds)
            .unwrap_or(defaults.0),
        value
            .and_then(|freshness| freshness.max_block_lag)
            .unwrap_or(defaults.1),
        value
            .and_then(|freshness| freshness.max_clock_skew_seconds)
            .unwrap_or(defaults.2),
    );
    if values.0 > 86_400 || values.1 > 1_024 || values.2 > 300 {
        return domain_error(SwapQuoteErrorCode::InvalidArgument);
    }
    Ok(NormalizedFreshness {
        block_age_seconds: values.0,
        block_lag: values.1,
        clock_skew_seconds: values.2,
    })
}

fn is_known_chain(chain_id: &str) -> bool {
    DEX_CHAIN_IDS
        .iter()
        .any(|(_, candidate)| *candidate == chain_id)
}

pub(super) fn chain_id(name: &str) -> &'static str {
    DEX_CHAIN_IDS
        .iter()
        .find(|(candidate, _)| *candidate == name)
        .map_or("", |(_, value)| value)
}

fn is_opaque_id(value: &str) -> bool {
    let mut bytes = value.bytes();
    matches!(bytes.next(), Some(b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9'))
        && bytes
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-'))
}

fn ordered_pair<'a>(left: &'a str, right: &'a str) -> (&'a str, &'a str) {
    if left <= right {
        (left, right)
    } else {
        (right, left)
    }
}

pub(super) fn parse_canonical_decimal(value: &str, positive: bool) -> SwapResult<BigUint> {
    if value.is_empty()
        || value.len() > UINT256_DECIMAL_MAX_LENGTH
        || !value.bytes().all(|byte| byte.is_ascii_digit())
        || (value.len() > 1 && value.as_bytes()[0] == b'0')
    {
        return domain_error(SwapQuoteErrorCode::InvalidArgument);
    }
    let Some(parsed) = BigUint::parse_bytes(value.as_bytes(), 10) else {
        return domain_error(SwapQuoteErrorCode::InvalidArgument);
    };
    if positive && parsed == BigUint::default() {
        return domain_error(SwapQuoteErrorCode::InvalidArgument);
    }
    ensure_uint256(parsed, SwapQuoteErrorCode::InvalidArgument)
}
