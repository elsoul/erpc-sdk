use super::MayanSwiftV2BridgeConfig;
use serde_json::Value;

#[test]
fn a_bridge_asks_the_documented_addresses() {
    let defaults = include_str!("../../../../registry/fixtures/default-values.json");
    let defaults: Value = serde_json::from_str(defaults).unwrap();
    let config = MayanSwiftV2BridgeConfig::new();
    let quote = format!("{}/quote", config.builder_endpoint);
    let status = format!("{}/swap/trx/0x{}", config.explorer_endpoint, "1".repeat(64));
    assert_eq!(defaults["addresses"]["bridgeQuote"], quote);
    assert_eq!(defaults["addresses"]["bridgeStatus"], status);
}
