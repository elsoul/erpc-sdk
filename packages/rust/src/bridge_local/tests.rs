//! Fixed vectors of the hashes, the source swap address, the curve check, program derived
//! addresses, and lookup tables.

mod bounds;
mod build;
mod connection;

use serde_json::Value;

use super::{
    address::{find_program_address, is_on_curve_zip215},
    encoding::sha256_hex,
    evidence::decode_lookup_table,
    order::{hash_order, parse_local_quote, plan_hash, quote_binding_hash},
    route::{local_route, trim_local_raw_trailing_json_whitespace, validate_local_raw_quote},
    source_swap::build_source_swap_url,
    source_swap_check::validate_source_swap,
    types::{
        MayanSwiftV2LocalSourceSwapPlan, SOLANA_ADDRESS_LOOKUP_TABLE_OWNER, SOLANA_SWIFT_PROGRAM,
    },
};
use crate::{
    bridge::{
        BridgeErrorCode, MayanSwiftV2BridgeClient, MayanSwiftV2Quote, MayanSwiftV2QuoteRequest,
        parse_provider_response,
    },
    shared::encoding::encode_base58,
};

const LOCAL_FIXTURE: &str =
    include_str!("../../../../registry/fixtures/mayan-swift-v2-local-build-cases.json");

fn fixture() -> Value {
    serde_json::from_str(LOCAL_FIXTURE).expect("local fixture JSON")
}

fn normalized_quote(fixture: &Value, index: usize) -> MayanSwiftV2Quote {
    serde_json::from_value(fixture["quotes"][index]["normalizedQuote"].clone()).expect("quote")
}

#[test]
fn local_hash_vectors_match_the_frozen_contract() {
    let fixture = fixture();
    let quote = normalized_quote(&fixture, 0);
    let facts = local_route(&quote).expect("EURC route");
    let parsed = parse_local_quote(&quote, &facts).expect("EURC local quote");
    let swapper = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let destination = "HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b";
    let nonce = "0x00112233445566778899aabbccddeeff";
    let order = hash_order(
        &quote,
        &facts,
        swapper,
        destination,
        nonce,
        parsed.cancel_fee,
        parsed.refund_fee,
        parsed.mode,
    )
    .expect("order hash");
    assert_eq!(
        order,
        "0x2b829e91e9aecd4a43d5c1345feda1bc4e6b6ecb538684ead21ce04d9e0f6cbc"
    );
    let raw_hash = sha256_hex(quote.raw_signed_quote_json.as_bytes());
    assert_eq!(
        raw_hash,
        "5e914957de7c12b0fa93e462ebe1ef1ca5875736915acdc63c98694c7c9c4189"
    );
    let binding = quote_binding_hash(&facts, &quote, &raw_hash, nonce, swapper, destination);
    assert_eq!(
        binding,
        "8307b90ff89eb633da5bc04ff4ee38344b431e4ebb8c3ee9b9e9fe2c0909ea5d"
    );
}

#[test]
fn local_trailing_json_whitespace_preserves_raw_bytes_and_hosted_framing() {
    let fixture = fixture();
    let quote = normalized_quote(&fixture, 0);
    assert!(quote.raw_signed_quote_json.ends_with('\n'));
    let original_raw = quote.raw_signed_quote_json.clone();
    let facts = local_route(&quote).expect("EURC route");
    let client = MayanSwiftV2BridgeClient::new(crate::bridge::MayanSwiftV2BridgeConfig::new())
        .expect("local client")
        .with_clock(1_789_600_000);
    let request = MayanSwiftV2QuoteRequest {
        source_chain_id: quote.source_chain_id.clone(),
        destination_chain_id: quote.destination_chain_id.clone(),
        source_token_deployment_id: quote.source_token_deployment_id.clone(),
        destination_token_deployment_id: quote.destination_token_deployment_id.clone(),
        amount_in: quote.amount_in.clone(),
        slippage_bps: quote.slippage_bps,
    };
    assert_eq!(
        crate::bridge::validate_raw_quote_for_build(&quote, &request, &facts, &client)
            .expect_err("hosted framing must remain strict")
            .code(),
        BridgeErrorCode::QuoteMismatch
    );
    validate_local_raw_quote(&client, &quote, &facts).expect("local trailing trim");
    assert_eq!(quote.raw_signed_quote_json, original_raw);
    assert!(!trim_local_raw_trailing_json_whitespace(&quote.raw_signed_quote_json).ends_with('\n'));
}

#[test]
fn local_evm_source_swap_plan_hash_matches_the_frozen_vector() {
    let fixture = fixture();
    let quote = normalized_quote(&fixture, 0);
    let facts = local_route(&quote).expect("EURC route");
    let parsed = parse_local_quote(&quote, &facts).expect("EURC local quote");
    let body = fixture["sourceSwapMocks"][0]["response"]["body"]
        .as_str()
        .expect("source swap body");
    let response = parse_provider_response(body.to_owned()).expect("source swap JSON");
    let mut source_swap = validate_source_swap(
        &quote,
        &facts,
        &response.root.value,
        None,
        None,
        "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        &parsed.minimum_intermediate_amount,
    )
    .expect("source swap");
    if let MayanSwiftV2LocalSourceSwapPlan::EvmRouter {
        raw_response_sha256,
        raw_provider_source_swap_json,
        ..
    } = &mut source_swap
    {
        *raw_response_sha256 = sha256_hex(body.as_bytes());
        *raw_provider_source_swap_json = body.to_owned();
    }
    let hash = plan_hash(
        "8307b90ff89eb633da5bc04ff4ee38344b431e4ebb8c3ee9b9e9fe2c0909ea5d",
        &source_swap,
    )
    .expect("plan hash");
    assert_eq!(
        hash,
        "de31f6a691edaeab5a1c5dfa68ab6c9a88f98fefdfc1142f28d555d77258d473"
    );
}

#[test]
fn a_client_without_local_settings_asks_the_documented_source_swap_address() {
    let fixture = fixture();
    let quote = normalized_quote(&fixture, 0);
    let facts = local_route(&quote).expect("EURC route");
    let parsed = parse_local_quote(&quote, &facts).expect("EURC local quote");
    let swapper = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let url = build_source_swap_url(None, &quote, &facts, &parsed, swapper, "").expect("URL");
    assert_eq!(fixture["cases"][0]["httpTrace"][0]["url"], url.as_str());
}

#[test]
fn edwards_zip215_private_vectors_cover_identity_sign_and_invalid_sqrt() {
    let mut identity = [0_u8; 32];
    identity[0] = 1;
    assert!(is_on_curve_zip215(&identity));
    let mut identity_sign_one = identity;
    identity_sign_one[31] |= 0x80;
    assert!(is_on_curve_zip215(&identity_sign_one));

    // p = 2^255 - 19, encoded little-endian. ZIP215 accepts this
    // non-canonical y encoding after field reduction.
    let mut noncanonical_y = [0xff_u8; 32];
    noncanonical_y[0] = 0xed;
    noncanonical_y[31] = 0x7f;
    assert!(is_on_curve_zip215(&noncanonical_y));

    let invalid_sqrt = [2_u8; 32].map(|value| if value == 2 { 2 } else { 0 });
    assert!(!is_on_curve_zip215(&invalid_sqrt));
}

#[test]
fn pda_seed_and_bump_bounds_are_rejected_without_io() {
    let program = SOLANA_SWIFT_PROGRAM;
    let oversized_seed = [0_u8; 33];
    assert!(
        find_program_address(
            &[&oversized_seed],
            program,
            BridgeErrorCode::LocalPlanInvalid
        )
        .is_err()
    );
    let seeds = (0..17).map(|_| &[0_u8; 1][..]).collect::<Vec<_>>();
    assert!(find_program_address(&seeds, program, BridgeErrorCode::LocalPlanInvalid).is_err());
    assert!(
        find_program_address(
            &[b"STATE_SOURCE"],
            program,
            BridgeErrorCode::LocalPlanInvalid
        )
        .is_ok()
    );
}

#[test]
fn lookup_table_private_vectors_enforce_layout_and_same_slot_prefix() {
    let context_slot = 42_u64;
    let mut data = vec![0_u8; 56 + 64];
    data[0..4].copy_from_slice(&1_u32.to_le_bytes());
    data[4..12].copy_from_slice(&u64::MAX.to_le_bytes());
    data[12..20].copy_from_slice(&context_slot.to_le_bytes());
    data[20] = 1;
    data[21] = 0;
    let first = [7_u8; 32];
    let second = [8_u8; 32];
    data[56..88].copy_from_slice(&first);
    data[88..120].copy_from_slice(&second);
    let table = decode_lookup_table(
        "Ff3yi1meWQQ19VPZMzGg6H8JQQeRudiV7QtVtyzJyoht".to_owned(),
        &data,
        SOLANA_ADDRESS_LOOKUP_TABLE_OWNER,
        context_slot,
        BridgeErrorCode::SourceRpcInvalidResponse,
    )
    .expect("active prefix");
    assert_eq!(table.addresses, vec![encode_base58(&first)]);

    let mut wrong_kind = data.clone();
    wrong_kind[0] = 2;
    assert!(
        decode_lookup_table(
            "Ff3yi1meWQQ19VPZMzGg6H8JQQeRudiV7QtVtyzJyoht".to_owned(),
            &wrong_kind,
            SOLANA_ADDRESS_LOOKUP_TABLE_OWNER,
            context_slot,
            BridgeErrorCode::SourceRpcInvalidResponse,
        )
        .is_err()
    );
}
