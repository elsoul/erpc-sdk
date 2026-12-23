//! The constant-product calculation and the quote it returns.

use num_bigint::BigUint;

use super::{
    abi::{ensure_uint256, parse_decimal_quantity},
    errors::{SwapQuoteErrorCode, SwapResult, domain_error},
    types::{
        CalculatedQuote, EvmBlockSnapshot, EvmState, ExactInputQuoteResult, NormalizedRequest,
        QuoteFee,
    },
};
use crate::{
    dex_catalog::DEX_CATALOG_CONTENT_DIGEST,
    token_catalog::{TOKEN_CATALOG_CONTENT_DIGEST, get_token_deployment},
};

pub(super) fn calculate_quote(
    normalized: &NormalizedRequest,
    state: &EvmState,
) -> SwapResult<CalculatedQuote> {
    let fee_numerator = parse_decimal_quantity(
        normalized.pool.adapter.fee_numerator,
        SwapQuoteErrorCode::Arithmetic,
    )?;
    let fee_denominator = parse_decimal_quantity(
        normalized.pool.adapter.fee_denominator,
        SwapQuoteErrorCode::Arithmetic,
    )?;
    if fee_denominator <= fee_numerator {
        return domain_error(SwapQuoteErrorCode::Arithmetic);
    }
    let Some(token0) = get_token_deployment(normalized.pool.token0_deployment_id) else {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    };
    let (Some(token0_address), Some(input_address), Some(output_address)) = (
        token0.address,
        normalized.input.address,
        normalized.output.address,
    ) else {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    };
    let input_is_token0 = input_address.eq_ignore_ascii_case(token0_address);
    let output_is_token0 = output_address.eq_ignore_ascii_case(token0_address);
    if input_is_token0 == output_is_token0 {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    }
    let (reserve_in, reserve_out) = if input_is_token0 {
        (&state.reserve0, &state.reserve1)
    } else {
        (&state.reserve1, &state.reserve0)
    };
    if reserve_in == &BigUint::default() || reserve_out == &BigUint::default() {
        return domain_error(SwapQuoteErrorCode::InsufficientLiquidity);
    }

    let fee_factor = &fee_denominator - &fee_numerator;
    let adjusted = ensure_uint256(
        normalized.amount_in.clone() * &fee_factor,
        SwapQuoteErrorCode::Arithmetic,
    )?;
    let reserve_product = ensure_uint256(
        reserve_in.clone() * &fee_denominator,
        SwapQuoteErrorCode::Arithmetic,
    )?;
    let denominator = ensure_uint256(reserve_product + &adjusted, SwapQuoteErrorCode::Arithmetic)?;
    if denominator == BigUint::default() {
        return domain_error(SwapQuoteErrorCode::Arithmetic);
    }
    let numerator = ensure_uint256(
        adjusted.clone() * reserve_out,
        SwapQuoteErrorCode::Arithmetic,
    )?;
    let amount_out = ensure_uint256(numerator / denominator, SwapQuoteErrorCode::Arithmetic)?;
    if amount_out == BigUint::default() || amount_out > *reserve_out {
        return domain_error(SwapQuoteErrorCode::InsufficientLiquidity);
    }
    Ok(CalculatedQuote {
        amount_out,
        fee_numerator,
        fee_denominator,
    })
}

pub(super) fn quote_result(
    normalized: &NormalizedRequest,
    state: &EvmState,
    calculated: &CalculatedQuote,
) -> ExactInputQuoteResult {
    ExactInputQuoteResult {
        quote_kind: "exact-input",
        chain_id: normalized.request.chain_id.clone(),
        pool_definition_id: normalized.request.pool_definition_id.clone(),
        dex_deployment_id: normalized.pool.dex_deployment_id.to_owned(),
        adapter_kind: normalized.pool.adapter.kind.to_owned(),
        input_token_deployment_id: normalized.request.input_token_deployment_id.clone(),
        output_token_deployment_id: normalized.request.output_token_deployment_id.clone(),
        amount_in: normalized.amount_in.to_str_radix(10),
        amount_out: calculated.amount_out.to_str_radix(10),
        fee: QuoteFee {
            numerator: calculated.fee_numerator.to_str_radix(10),
            denominator: calculated.fee_denominator.to_str_radix(10),
        },
        snapshot: EvmBlockSnapshot {
            kind: "evm-block",
            block_number: state.initial.number.to_str_radix(10),
            block_hash: state.initial.hash.clone(),
            block_timestamp: state.initial.timestamp.to_str_radix(10),
        },
        token_catalog_digest: TOKEN_CATALOG_CONTENT_DIGEST,
        dex_catalog_digest: DEX_CATALOG_CONTENT_DIGEST,
    }
}
