//! Matches a direction against the generated bridge capabilities.

use std::sync::LazyLock;

use serde::Deserialize;

use super::{
    capabilities_direction::{BridgeAsset, DirectionFacts, ETHEREUM_CHAIN_ID, SOLANA_CHAIN_ID},
    config::{DEFAULT_BUILDER_ENDPOINT, DEFAULT_EXPLORER_ENDPOINT},
    errors::{BridgeErrorCode, BridgeResult, bridge_error},
};
use crate::generated::bridge_capabilities::{
    BRIDGE_CAPABILITIES_AS_OF_DATE, BRIDGE_CAPABILITIES_CONTENT_DIGEST, BRIDGE_CAPABILITIES_JSON,
};

pub(crate) const ETHEREUM_FORWARDER: &str = "0x337685fdab40d39bd02028545a4ffa7d287cc3e2";
pub(crate) const SOLANA_JUPITER_V6: &str = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const ETHEREUM_EURC_FORWARDER_SELECTOR: &str = "0x30dedc57";
const ETHEREUM_USDC_FORWARDER_SELECTOR: &str = "0xe4269fc4";

const DEPENDENCIES: &[&str] = &[
    "mayan-hosted-quote-api",
    "mayan-hosted-transaction-builder",
    "mayan-hosted-source-swap-builder",
    "swift-auction-solvers",
    "relayers",
    "wormhole-guardian-messaging",
    "mayan-explorer-indexer",
];
const DIRECT_USDC_DEPENDENCIES: &[&str] = &[
    "mayan-hosted-quote-api",
    "mayan-hosted-transaction-builder",
    "swift-auction-solvers",
    "relayers",
    "wormhole-guardian-messaging",
    "mayan-explorer-indexer",
];

#[allow(clippy::struct_field_names)]
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct BridgeCapability {
    bridge_capability_id: String,
    provider_id: String,
    capability_kind: String,
    source_chain_id: String,
    destination_chain_id: String,
    source_token_deployment_id: String,
    destination_token_deployment_id: String,
    source_token_address: String,
    destination_token_address: String,
    source_token_standard: String,
    destination_token_standard: String,
    source_token_decimals: u8,
    destination_token_decimals: u8,
    source_provider_chain_name: String,
    destination_provider_chain_name: String,
    source_provider_chain_id: u8,
    destination_provider_chain_id: u8,
    source_wormhole_chain_id: u8,
    destination_wormhole_chain_id: u8,
    source_usdc_deployment_id: String,
    source_usdc_address: String,
    source_usdc_standard: String,
    source_usdc_decimals: u8,
    swift_contract: String,
    forwarder_address: Option<String>,
    forwarder_function_selector: Option<String>,
    jupiter_program_address: Option<String>,
    builder_endpoint: String,
    explorer_endpoint: String,
    dependencies: Vec<String>,
    status: String,
}

/// The generated table, read once. It is `None` when it does not have this shape.
static CAPABILITIES: LazyLock<Option<Vec<BridgeCapability>>> =
    LazyLock::new(|| serde_json::from_str(BRIDGE_CAPABILITIES_JSON).ok());

pub(super) fn expected_dependencies(facts: &DirectionFacts) -> Vec<String> {
    let mut dependencies = if facts.asset == BridgeAsset::Usdc {
        DIRECT_USDC_DEPENDENCIES
    } else {
        DEPENDENCIES
    }
    .iter()
    .map(|value| (*value).to_owned())
    .collect::<Vec<_>>();
    if facts.asset == BridgeAsset::Eurc && facts.source_chain_id == SOLANA_CHAIN_ID {
        dependencies.push("jupiter-v6-source-swap".to_owned());
    }
    dependencies
}

pub(super) fn expected_forwarder_selector(facts: &DirectionFacts) -> Option<&'static str> {
    (facts.source_chain_id == ETHEREUM_CHAIN_ID).then_some(if facts.asset == BridgeAsset::Usdc {
        ETHEREUM_USDC_FORWARDER_SELECTOR
    } else {
        ETHEREUM_EURC_FORWARDER_SELECTOR
    })
}

/// Checks that the generated record of a direction says what the code expects.
pub(super) fn check_capability(facts: &DirectionFacts) -> BridgeResult<()> {
    if BRIDGE_CAPABILITIES_CONTENT_DIGEST.len() != 64 || BRIDGE_CAPABILITIES_AS_OF_DATE.len() != 10
    {
        return Err(bridge_error(BridgeErrorCode::UnsupportedRoute));
    }
    let Some(capability) = CAPABILITIES.iter().flatten().find(|entry| {
        entry.bridge_capability_id == facts.bridge_capability_id
            && entry.source_chain_id == facts.source_chain_id
            && entry.destination_chain_id == facts.destination_chain_id
            && entry.source_token_deployment_id == facts.source_token_deployment_id
            && entry.destination_token_deployment_id == facts.destination_token_deployment_id
    }) else {
        return Err(bridge_error(BridgeErrorCode::UnsupportedRoute));
    };
    let eth_source = facts.source_chain_id == ETHEREUM_CHAIN_ID;
    let expected_forwarder = eth_source.then(|| ETHEREUM_FORWARDER.to_owned());
    let expected_forwarder_selector = expected_forwarder_selector(facts).map(str::to_owned);
    let expected_jupiter =
        (facts.asset == BridgeAsset::Eurc && !eth_source).then(|| SOLANA_JUPITER_V6.to_owned());
    let matches = capability.provider_id == "mayan-swift-v2"
        && capability.capability_kind == "external-provider-dynamic"
        && capability
            .source_token_address
            .eq_ignore_ascii_case(facts.source_token_address)
        && (facts.destination_chain_id != ETHEREUM_CHAIN_ID
            || capability
                .destination_token_address
                .eq_ignore_ascii_case(facts.destination_token_address))
        && capability.destination_token_address == facts.destination_token_address
        && capability.source_token_standard == facts.source_token_standard
        && capability.destination_token_standard == facts.destination_token_standard
        && capability.source_token_decimals == 6
        && capability.destination_token_decimals == 6
        && capability.source_provider_chain_name == facts.source_provider_chain_name
        && capability.destination_provider_chain_name == facts.destination_provider_chain_name
        && capability.source_provider_chain_id == facts.source_provider_chain_id
        && capability.destination_provider_chain_id == facts.destination_provider_chain_id
        && capability.source_wormhole_chain_id == facts.source_wormhole_chain_id
        && capability.destination_wormhole_chain_id == facts.destination_wormhole_chain_id
        && capability.source_usdc_deployment_id == facts.source_usdc_deployment_id
        && capability
            .source_usdc_address
            .eq_ignore_ascii_case(facts.source_usdc_address)
        && capability.source_usdc_standard == facts.source_usdc_standard
        && capability.source_usdc_decimals == 6
        && capability.swift_contract == facts.swift_contract
        && capability.forwarder_address == expected_forwarder
        && capability.forwarder_function_selector == expected_forwarder_selector
        && capability.jupiter_program_address == expected_jupiter
        && capability.builder_endpoint == DEFAULT_BUILDER_ENDPOINT
        && capability.explorer_endpoint == DEFAULT_EXPLORER_ENDPOINT
        && capability.dependencies == expected_dependencies(facts)
        && capability.status == "active";
    if !matches {
        return Err(bridge_error(BridgeErrorCode::UnsupportedRoute));
    }
    Ok(())
}
