//! Public requests and results, and the checked values the parts pass to each other.

use num_bigint::BigUint;
use serde::{Deserialize, Deserializer, Serialize, de::Error as _};

use crate::{
    dex_catalog::{DexDeployment, PoolDefinition},
    token_catalog::TokenDeployment,
};

/// Freshness limits for an exact-input quote. Omitted fields use SDK defaults.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SwapFreshness {
    /// Maximum age of the snapshot and final latest block, in seconds (0–86400).
    #[serde(
        default,
        deserialize_with = "deserialize_non_null_u64",
        skip_serializing_if = "Option::is_none"
    )]
    pub max_block_age_seconds: Option<u64>,
    /// Maximum block distance between the initial and final latest headers (0–1024).
    #[serde(
        default,
        deserialize_with = "deserialize_non_null_u64",
        skip_serializing_if = "Option::is_none"
    )]
    pub max_block_lag: Option<u64>,
    /// Maximum tolerated future clock skew, in seconds (0–300).
    #[serde(
        default,
        deserialize_with = "deserialize_non_null_u64",
        skip_serializing_if = "Option::is_none"
    )]
    pub max_clock_skew_seconds: Option<u64>,
}

fn deserialize_non_null_u64<'de, D>(deserializer: D) -> std::result::Result<Option<u64>, D::Error>
where
    D: Deserializer<'de>,
{
    Option::<u64>::deserialize(deserializer)?
        .map(Some)
        .ok_or_else(|| D::Error::custom("freshness values must be integers when present"))
}

/// Exact-input quote request with the six contract fields.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ExactInputQuoteRequest {
    /// Chain-qualified catalog identifier.
    pub chain_id: String,
    /// Opaque catalog pool identifier.
    pub pool_definition_id: String,
    /// Opaque input token deployment identifier.
    pub input_token_deployment_id: String,
    /// Opaque output token deployment identifier.
    pub output_token_deployment_id: String,
    /// Positive canonical decimal amount in base units.
    pub amount_in: String,
    /// Optional block freshness limits.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub freshness: Option<SwapFreshness>,
}

/// Alias for callers that prefer the swap-specific request name.
pub type SwapQuoteRequest = ExactInputQuoteRequest;

/// Request for unsigned ERC20-to-ERC20 preparation or RPC simulation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PrepareExactInputSwapRequest {
    /// Chain-qualified catalog identifier.
    pub chain_id: String,
    /// Opaque catalog pool identifier.
    pub pool_definition_id: String,
    /// Opaque input token deployment identifier.
    pub input_token_deployment_id: String,
    /// Opaque output token deployment identifier.
    pub output_token_deployment_id: String,
    /// Positive canonical decimal amount in base units.
    pub amount_in: String,
    /// Optional block freshness limits.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub freshness: Option<SwapFreshness>,
    /// Nonzero EVM address that owns the input tokens.
    pub sender: String,
    /// Nonzero EVM address that receives the output tokens.
    pub recipient: String,
    /// Slippage tolerance in basis points, from 0 through 9999.
    pub slippage_bps: u64,
    /// Positive canonical decimal deadline in seconds.
    pub deadline: String,
}

/// Alias for callers that prefer a shorter execution request name.
pub type ExactInputSwapRequest = PrepareExactInputSwapRequest;

/// One ERC20 deployment and address in an execution path.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwapPathEntry {
    /// Opaque token deployment identifier.
    pub token_deployment_id: String,
    /// Lowercase 20-byte EVM token address.
    pub address: String,
    /// Token standard discriminator.
    pub standard: String,
    /// Catalog representation discriminator.
    pub representation_kind: String,
}

/// Alias matching the full exact-input path entry name.
pub type ExactInputSwapPathEntry = SwapPathEntry;

/// Chain-bound unsigned EVM transaction envelope.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvmUnsignedTransaction {
    /// Transaction envelope discriminator.
    pub kind: String,
    /// Canonical CAIP-2 chain identifier.
    pub chain_id: String,
    /// Lowercase sender address.
    pub from: String,
    /// Lowercase reviewed router address.
    pub to: String,
    /// Lowercase ABI calldata.
    pub data: String,
    /// Canonical decimal zero value.
    pub value: String,
}

/// Allowance requirement attached to a prepared swap.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwapAllowance {
    /// Input token deployment identifier.
    pub token_deployment_id: String,
    /// Lowercase input token address.
    pub token_address: String,
    /// Lowercase allowance owner address.
    pub owner: String,
    /// Lowercase reviewed router spender address.
    pub spender: String,
    /// Canonical decimal amount required by the swap.
    pub required_amount: String,
}

/// Unsigned ERC20-to-ERC20 router preparation.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExactInputSwapPreparation {
    /// Preparation discriminator.
    pub preparation_kind: String,
    /// Reviewed execution capability identifier.
    pub execution_capability_id: String,
    /// SHA-256 digest of the canonical runtime capability projection.
    pub execution_capability_digest: String,
    /// Fresh quote used to construct the transaction.
    pub quote: ExactInputQuoteResult,
    /// Canonical decimal minimum output after slippage.
    pub minimum_amount_out: String,
    /// Slippage tolerance in basis points.
    pub slippage_bps: u64,
    /// Canonical decimal deadline in seconds.
    pub deadline: String,
    /// Lowercase recipient address.
    pub recipient: String,
    /// Exactly two entries, input followed by output.
    pub path: Vec<SwapPathEntry>,
    /// Chain-bound unsigned transaction envelope.
    pub transaction: EvmUnsignedTransaction,
    /// Input allowance requirement for the reviewed router.
    pub allowance: SwapAllowance,
}

/// Alias for the preparation result.
pub type PrepareExactInputSwapResult = ExactInputSwapPreparation;

/// Alias for callers that use the generic preparation name.
pub type SwapPreparation = ExactInputSwapPreparation;

/// Result of a simulated prepared swap.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExactInputSwapSimulation {
    /// Simulation discriminator.
    pub simulation_kind: String,
    /// Fresh unsigned preparation used for this simulation.
    pub preparation: ExactInputSwapPreparation,
    /// Block snapshot used for the simulation.
    pub snapshot: EvmBlockSnapshot,
    /// Canonical decimal current input-token allowance.
    pub current_allowance: String,
    /// Exact simulated amounts, input followed by output.
    pub amounts: Vec<String>,
    /// Canonical decimal simulated output amount.
    pub amount_out: String,
}

/// Alias for the simulation result.
pub type SimulateExactInputSwapResult = ExactInputSwapSimulation;

/// Alias for callers that use the generic simulation name.
pub type SwapSimulation = ExactInputSwapSimulation;

/// Exact-input quote result.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExactInputQuoteResult {
    /// Quote contract discriminator.
    pub quote_kind: &'static str,
    /// Chain-qualified catalog identifier.
    pub chain_id: String,
    /// Opaque catalog pool identifier.
    pub pool_definition_id: String,
    /// Opaque catalog DEX identifier.
    pub dex_deployment_id: String,
    /// Catalog adapter kind.
    pub adapter_kind: String,
    /// Opaque input token deployment identifier.
    pub input_token_deployment_id: String,
    /// Opaque output token deployment identifier.
    pub output_token_deployment_id: String,
    /// Canonical decimal input amount.
    pub amount_in: String,
    /// Canonical decimal output amount.
    pub amount_out: String,
    /// Applied fee fraction.
    pub fee: QuoteFee,
    /// Block snapshot used for every pool read.
    pub snapshot: EvmBlockSnapshot,
    /// Token catalog content digest.
    pub token_catalog_digest: &'static str,
    /// DEX catalog content digest.
    pub dex_catalog_digest: &'static str,
}

/// Fee fraction included in an exact-input quote.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct QuoteFee {
    /// Fee numerator.
    pub numerator: String,
    /// Fee denominator.
    pub denominator: String,
}

/// EVM block snapshot included in an exact-input quote.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvmBlockSnapshot {
    /// Snapshot kind discriminator.
    pub kind: &'static str,
    /// Decimal block number.
    pub block_number: String,
    /// Lowercase 32-byte block hash.
    pub block_hash: String,
    /// Decimal block timestamp.
    pub block_timestamp: String,
}

#[derive(Clone)]
pub(super) struct NormalizedFreshness {
    pub(super) block_age_seconds: u64,
    pub(super) block_lag: u64,
    pub(super) clock_skew_seconds: u64,
}

pub(super) struct NormalizedRequest {
    pub(super) request: ExactInputQuoteRequest,
    pub(super) amount_in: BigUint,
    pub(super) pool: &'static PoolDefinition,
    pub(super) dex: &'static DexDeployment,
    pub(super) input: &'static TokenDeployment,
    pub(super) output: &'static TokenDeployment,
    pub(super) freshness: NormalizedFreshness,
}

#[derive(Clone)]
pub(super) struct BlockHeader {
    pub(super) number: BigUint,
    pub(super) hash: String,
    pub(super) timestamp: BigUint,
}

pub(super) struct EvmState {
    pub(super) initial: BlockHeader,
    pub(super) latest_after_reads: BlockHeader,
    pub(super) reserve0: BigUint,
    pub(super) reserve1: BigUint,
}

#[derive(Debug)]
pub(super) struct CalculatedQuote {
    pub(super) amount_out: BigUint,
    pub(super) fee_numerator: BigUint,
    pub(super) fee_denominator: BigUint,
}

#[allow(clippy::struct_field_names)]
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct SwapExecutionCapability {
    pub(super) swap_execution_capability_id: String,
    pub(super) chain_id: String,
    pub(super) dex_deployment_id: String,
    pub(super) pool_definition_id: String,
    pub(super) factory_address: String,
    pub(super) router_address: String,
    pub(super) router_kind: String,
    pub(super) adapter_kind: String,
    pub(super) token0_deployment_id: String,
    pub(super) token0_address: String,
    pub(super) token0_standard: String,
    pub(super) token1_deployment_id: String,
    pub(super) token1_address: String,
    pub(super) token1_standard: String,
    pub(super) wrapped_native_token_deployment_id: String,
    pub(super) wrapped_native_token_address: String,
    pub(super) wrapped_native_function_selector: String,
    pub(super) function_kind: String,
    pub(super) function_signature: String,
    pub(super) function_selector: String,
    pub(super) status: String,
}

#[derive(Clone, Debug)]
pub(super) struct NormalizedExecutionScalars {
    pub(super) sender: String,
    pub(super) recipient: String,
    pub(super) slippage_bps: u64,
    pub(super) deadline: String,
    pub(super) deadline_value: BigUint,
}

pub(super) struct PreparedExecution {
    pub(super) preparation: ExactInputSwapPreparation,
    pub(super) initial: BlockHeader,
    pub(super) freshness: NormalizedFreshness,
}
