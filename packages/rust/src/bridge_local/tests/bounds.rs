//! What the shared cases cannot reach: the widest numbers, and an empty text as a minimum.

use super::{fixture, normalized_quote};
use crate::{
    bridge::{BridgeErrorCode, MayanSwiftV2BridgeClient, MayanSwiftV2BridgeConfig},
    bridge_local::{
        swap_bounds::check_minimum,
        types::{MayanSwiftV2LocalBuildRequest, MayanSwiftV2LocalContext},
    },
};

#[test]
fn the_widest_numbers_are_compared_and_do_not_overflow() {
    let mut quote = normalized_quote(&fixture(), 0);
    let widest = u64::MAX.to_string();
    quote.amount_in.clone_from(&widest);
    quote.slippage_bps = 0;
    // The highest price that the feeds can give: the wanted amount has 141 bits.
    let refused = check_minimum(&quote, &widest, i64::MAX.unsigned_abs());
    assert_eq!(
        refused.expect_err("minimum").reason(),
        Some("minimum-too-low")
    );
    // One unit of price is almost nothing for the same amount.
    check_minimum(&quote, &widest, 1).expect("minimum");
}

#[tokio::test]
async fn an_empty_minimum_is_not_a_missing_one() {
    let quote = normalized_quote(&fixture(), 2);
    let client = MayanSwiftV2BridgeClient::new(MayanSwiftV2BridgeConfig::new())
        .expect("client")
        .with_clock(1_789_600_000);
    let context = MayanSwiftV2LocalContext {
        quote: quote.clone(),
        swapper_address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
        destination_address: "HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b".to_owned(),
        order_nonce: "0x112233445566778899aabbccddeeff00".to_owned(),
    };
    let plan = client.prepare_source_swap(context.clone()).await;
    let request = MayanSwiftV2LocalBuildRequest {
        quote,
        swapper_address: context.swapper_address,
        destination_address: context.destination_address,
        order_nonce: context.order_nonce,
        source_swap_plan: plan.expect("plan"),
    };
    let build = |minimum: &'static str| {
        client.build_local_unsigned_with_minimum(request.clone(), minimum, None)
    };
    let error = build("").await.expect_err("empty minimum");
    assert_eq!(error.code(), BridgeErrorCode::LocalBuildInvalid);
    assert_eq!(error.reason(), None);
    // A minimum that the quote meets gets as far as the missing node.
    let error = build("1").await.expect_err("missing node");
    assert_eq!(error.code(), BridgeErrorCode::LocalRpcRequired);
}
