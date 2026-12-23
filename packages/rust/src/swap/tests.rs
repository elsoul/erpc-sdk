//! Unit tests of the parsers, the calculation, and the reviewed pool table.

mod execution_parity;
mod lookup;
mod quote_parity;
mod server;

use num_bigint::BigUint;
use serde_json::json;

use self::lookup::chain_id;
use super::{
    abi::parse_address_word,
    capabilities::matches_supported_quote_capability,
    errors::SwapQuoteErrorCode,
    quote::calculate_quote,
    request::parse_canonical_decimal,
    types::{
        BlockHeader, EvmState, ExactInputQuoteRequest, NormalizedFreshness, NormalizedRequest,
        SwapFreshness,
    },
};
use crate::{
    dex_catalog::{get_dex_deployment, get_pool_definition},
    token_catalog::{TokenRepresentationKind, get_token_deployment},
};

#[test]
fn canonical_amount_parser_accepts_large_uint256_text() {
    let value = parse_canonical_decimal("9007199254740993", true).expect("valid amount");
    assert_eq!(value.to_str_radix(10), "9007199254740993");
    assert!(
        parse_canonical_decimal(
            "115792089237316195423570985008687907853269984665640564039457584007913129639935",
            true
        )
        .is_ok()
    );
    assert!(parse_canonical_decimal("01", true).is_err());
    assert!(parse_canonical_decimal("0", true).is_err());
}

#[test]
fn freshness_deserialization_distinguishes_omitted_and_null_values() {
    let omitted: SwapFreshness = serde_json::from_str("{}").expect("omitted defaults");
    assert_eq!(omitted, SwapFreshness::default());
    assert!(serde_json::from_str::<SwapFreshness>(r#"{"maxBlockAgeSeconds":null}"#).is_err());
}

#[test]
fn abi_words_require_exact_padding_and_width() {
    let address = json!(format!("0x{}", "00".repeat(12) + &"11".repeat(20)));
    assert_eq!(
        parse_address_word(&address).unwrap(),
        format!("0x{}", "11".repeat(20))
    );
    let malformed = json!(format!("0x{}01", "00".repeat(12) + &"11".repeat(20)));
    assert!(parse_address_word(&malformed).is_err());
}

#[test]
fn quote_math_checks_each_uint256_intermediate() {
    let amount = BigUint::from(1_u32);
    let reserve = BigUint::from(1_u32);
    let normalized = NormalizedRequest {
        request: ExactInputQuoteRequest {
            chain_id: chain_id("ethereum").to_owned(),
            pool_definition_id: "pool-0001".to_owned(),
            input_token_deployment_id: "deployment-0002".to_owned(),
            output_token_deployment_id: "deployment-0008".to_owned(),
            amount_in: "1".to_owned(),
            freshness: None,
        },
        amount_in: amount.clone(),
        pool: get_pool_definition("pool-0001").unwrap(),
        dex: get_dex_deployment("dex-deployment-0001").unwrap(),
        input: get_token_deployment("deployment-0002").unwrap(),
        output: get_token_deployment("deployment-0008").unwrap(),
        freshness: NormalizedFreshness {
            block_age_seconds: 120,
            block_lag: 3,
            clock_skew_seconds: 5,
        },
    };
    let state = EvmState {
        initial: BlockHeader {
            number: BigUint::from(1_u32),
            hash: format!("0x{}", "11".repeat(32)),
            timestamp: BigUint::from(1_u32),
        },
        latest_after_reads: BlockHeader {
            number: BigUint::from(1_u32),
            hash: format!("0x{}", "11".repeat(32)),
            timestamp: BigUint::from(1_u32),
        },
        reserve0: reserve.clone(),
        reserve1: reserve,
    };
    assert_eq!(
        calculate_quote(&normalized, &state).unwrap_err().code(),
        Some(SwapQuoteErrorCode::InsufficientLiquidity)
    );
    let overflow = parse_canonical_decimal(
        "115792089237316195423570985008687907853269984665640564039457584007913129639935",
        true,
    )
    .unwrap();
    let mut overflow_normalized = normalized;
    overflow_normalized.amount_in = overflow;
    assert_eq!(
        calculate_quote(&overflow_normalized, &state)
            .unwrap_err()
            .code(),
        Some(SwapQuoteErrorCode::Arithmetic)
    );
}

#[test]
fn quote_capability_requires_the_exact_reviewed_tuple() {
    let pool = get_pool_definition("pool-0001").expect("Ethereum seed pool");
    let dex = get_dex_deployment("dex-deployment-0001").expect("Ethereum seed DEX");
    let input = get_token_deployment("deployment-0002").expect("WETH");
    let output = get_token_deployment("deployment-0008").expect("USDC");
    assert!(matches_supported_quote_capability(pool, dex, input, output));

    let mut unclassified = *input;
    unclassified.representation_kind = TokenRepresentationKind::Unclassified;
    assert!(!matches_supported_quote_capability(
        pool,
        dex,
        &unclassified,
        output
    ));

    let mut rebound = *output;
    rebound.address = Some("0x0000000000000000000000000000000000000001");
    assert!(!matches_supported_quote_capability(
        pool, dex, input, &rebound
    ));
}
