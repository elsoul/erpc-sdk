//! The reviewed pools a quote and an execution may use, matched against the catalog.

use std::sync::LazyLock;

use super::types::{NormalizedRequest, SwapExecutionCapability};
use crate::{
    dex_catalog::{DexDeployment, NATIVE_WRAP_DEFINITIONS, PoolDefinition},
    generated::swap_execution_capabilities::{
        SWAP_EXECUTION_CAPABILITIES_AS_OF_DATE, SWAP_EXECUTION_CAPABILITIES_JSON,
        SWAP_EXECUTION_FUNCTION_SELECTOR, SWAP_EXECUTION_FUNCTION_SIGNATURE,
    },
    shared::encoding::is_evm_address,
    token_catalog::{TokenDeployment, TokenStandard, TokenStatus, get_token_deployment},
};

pub(super) const SUPPORTED_QUOTE_ADAPTER: &str = "evm-constant-product-v2";

#[derive(Clone, Copy)]
struct SupportedQuoteCapability {
    chain_id: &'static str,
    dex_deployment_id: &'static str,
    factory_address: &'static str,
    pool_definition_id: &'static str,
    pool_address: &'static str,
    token0_deployment_id: &'static str,
    token0_address: &'static str,
    token0_decimals: u8,
    token0_standard: TokenStandard,
    token1_deployment_id: &'static str,
    token1_address: &'static str,
    token1_decimals: u8,
    token1_standard: TokenStandard,
    adapter_kind: &'static str,
    fee_numerator: &'static str,
    fee_denominator: &'static str,
}

// Quote eligibility is a handwritten review boundary. Catalog growth may add
// lookup, monitoring, or ranking records without granting them RPC quote
// access.
const SUPPORTED_QUOTE_CAPABILITIES: &[SupportedQuoteCapability] = &[
    SupportedQuoteCapability {
        chain_id: "eip155:1",
        dex_deployment_id: "dex-deployment-0001",
        factory_address: "0x5c69bee701ef814a2b6a3edd4b1652cb9cc5aa6f",
        pool_definition_id: "pool-0001",
        pool_address: "0xb4e16d0168e52d35cacd2c6185b44281ec28c9dc",
        token0_deployment_id: "deployment-0008",
        token0_address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        token0_decimals: 6,
        token0_standard: TokenStandard::Erc20,
        token1_deployment_id: "deployment-0002",
        token1_address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        token1_decimals: 18,
        token1_standard: TokenStandard::Erc20,
        adapter_kind: SUPPORTED_QUOTE_ADAPTER,
        fee_numerator: "3",
        fee_denominator: "1000",
    },
    SupportedQuoteCapability {
        chain_id: "eip155:43114",
        dex_deployment_id: "dex-deployment-0002",
        factory_address: "0x9ad6c38be94206ca50bb0d90783181662f0cfa10",
        pool_definition_id: "pool-0002",
        pool_address: "0xf4003f4efbe8691b60249e6afbd307abe7758adb",
        token0_deployment_id: "deployment-0004",
        token0_address: "0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7",
        token0_decimals: 18,
        token0_standard: TokenStandard::Erc20,
        token1_deployment_id: "deployment-0009",
        token1_address: "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e",
        token1_decimals: 6,
        token1_standard: TokenStandard::Erc20,
        adapter_kind: SUPPORTED_QUOTE_ADAPTER,
        fee_numerator: "3",
        fee_denominator: "1000",
    },
];

/// The generated table, read once.
static EXECUTION_CAPABILITIES: LazyLock<Vec<SwapExecutionCapability>> = LazyLock::new(|| {
    let _ = std::hint::black_box(SWAP_EXECUTION_CAPABILITIES_AS_OF_DATE);
    serde_json::from_str(SWAP_EXECUTION_CAPABILITIES_JSON)
        .expect("generated swap execution capabilities must be valid")
});

pub(super) fn execution_capability_for(
    normalized: &NormalizedRequest,
) -> Option<SwapExecutionCapability> {
    let capability = EXECUTION_CAPABILITIES
        .iter()
        .find(|entry| entry.pool_definition_id == normalized.pool.pool_definition_id)?;
    let quote_capability = SUPPORTED_QUOTE_CAPABILITIES
        .iter()
        .find(|entry| entry.pool_definition_id == normalized.pool.pool_definition_id)?;
    let wrapped = get_token_deployment(&capability.wrapped_native_token_deployment_id)?;
    let native_wrap = NATIVE_WRAP_DEFINITIONS.iter().find(|entry| {
        entry.chain_id == capability.chain_id
            && entry.wrapped_token_deployment_id == capability.wrapped_native_token_deployment_id
    })?;
    let input_address = normalized.input.address?;
    let output_address = normalized.output.address?;
    let token0 = get_token_deployment(&capability.token0_deployment_id)?;
    let token1 = get_token_deployment(&capability.token1_deployment_id)?;
    let token0_address = token0.address?;
    let token1_address = token1.address?;

    let rows_match = capability.status == "active"
        && capability.chain_id == normalized.pool.chain_id
        && capability.dex_deployment_id == normalized.pool.dex_deployment_id
        && capability.pool_definition_id == normalized.pool.pool_definition_id
        && capability.factory_address == normalized.dex.program_address
        && capability.router_address.starts_with("0x")
        && is_evm_address(&capability.router_address)
        && !capability.router_kind.is_empty()
        && capability.adapter_kind == SUPPORTED_QUOTE_ADAPTER
        && capability.token0_deployment_id == normalized.pool.token0_deployment_id
        && capability
            .token0_address
            .eq_ignore_ascii_case(token0_address)
        && capability.token0_standard == "erc20"
        && capability.token1_deployment_id == normalized.pool.token1_deployment_id
        && capability
            .token1_address
            .eq_ignore_ascii_case(token1_address)
        && capability.token1_standard == "erc20"
        && capability.wrapped_native_token_deployment_id == wrapped.deployment_id
        && capability
            .wrapped_native_token_address
            .eq_ignore_ascii_case(wrapped.address?)
        && wrapped.chain_id == normalized.pool.chain_id
        && wrapped.standard == TokenStandard::Erc20
        && wrapped.status == TokenStatus::Active
        && native_wrap.status == "active"
        && native_wrap.wrapped_token_deployment_id == capability.wrapped_native_token_deployment_id
        && capability
            .wrapped_native_function_selector
            .starts_with("0x")
        && capability.wrapped_native_function_selector.len() == 10
        && capability.function_kind == "exact-input-erc20-to-erc20"
        && capability.function_signature == SWAP_EXECUTION_FUNCTION_SIGNATURE
        && capability.function_selector == SWAP_EXECUTION_FUNCTION_SELECTOR
        && capability.router_address.len() == 42
        && normalized
            .pool
            .address
            .eq_ignore_ascii_case(quote_capability.pool_address)
        && normalized.pool.adapter.kind == quote_capability.adapter_kind
        && normalized.pool.adapter.fee_numerator == Some(quote_capability.fee_numerator)
        && normalized.pool.adapter.fee_denominator == Some(quote_capability.fee_denominator)
        && normalized.dex.dex_deployment_id == quote_capability.dex_deployment_id
        && normalized.dex.chain_id == quote_capability.chain_id
        && input_address != output_address;
    if !rows_match {
        return None;
    }

    // The generated row binds the exact reviewed ordered pair, while the
    // quote request may select either direction.
    let token_pair_matches = (normalized.input.deployment_id == capability.token0_deployment_id
        || normalized.input.deployment_id == capability.token1_deployment_id)
        && (normalized.output.deployment_id == capability.token0_deployment_id
            || normalized.output.deployment_id == capability.token1_deployment_id);
    token_pair_matches.then(|| capability.clone())
}

pub(super) fn matches_supported_quote_capability(
    pool: &PoolDefinition,
    dex: &DexDeployment,
    input: &TokenDeployment,
    output: &TokenDeployment,
) -> bool {
    fn matches_token(
        token: &TokenDeployment,
        chain_id: &str,
        deployment_id: &str,
        address: &str,
        decimals: u8,
        standard: TokenStandard,
    ) -> bool {
        token.chain_id == chain_id
            && token.deployment_id == deployment_id
            && token.address == Some(address)
            && token.decimals == decimals
            && token.standard == standard
    }

    let Some(capability) = SUPPORTED_QUOTE_CAPABILITIES
        .iter()
        .find(|entry| entry.pool_definition_id == pool.pool_definition_id)
    else {
        return false;
    };

    if input.representation_kind == crate::token_catalog::TokenRepresentationKind::Unclassified
        || output.representation_kind == crate::token_catalog::TokenRepresentationKind::Unclassified
    {
        return false;
    }

    let matches_input = matches_token(
        input,
        capability.chain_id,
        capability.token0_deployment_id,
        capability.token0_address,
        capability.token0_decimals,
        capability.token0_standard,
    ) || matches_token(
        input,
        capability.chain_id,
        capability.token1_deployment_id,
        capability.token1_address,
        capability.token1_decimals,
        capability.token1_standard,
    );
    let matches_output = matches_token(
        output,
        capability.chain_id,
        capability.token0_deployment_id,
        capability.token0_address,
        capability.token0_decimals,
        capability.token0_standard,
    ) || matches_token(
        output,
        capability.chain_id,
        capability.token1_deployment_id,
        capability.token1_address,
        capability.token1_decimals,
        capability.token1_standard,
    );

    pool.chain_id == capability.chain_id
        && pool.dex_deployment_id == capability.dex_deployment_id
        && pool.address == capability.pool_address
        && pool.token0_deployment_id == capability.token0_deployment_id
        && pool.token1_deployment_id == capability.token1_deployment_id
        && pool.adapter.kind == capability.adapter_kind
        && pool.adapter.fee_numerator == Some(capability.fee_numerator)
        && pool.adapter.fee_denominator == Some(capability.fee_denominator)
        && dex.dex_deployment_id == capability.dex_deployment_id
        && dex.chain_id == capability.chain_id
        && dex.program_address == capability.factory_address
        && dex.adapter_kind == capability.adapter_kind
        && matches_input
        && matches_output
}
