//! Public requests and results of the bridge.

use serde::{Deserialize, Serialize};

use super::client::MayanSwiftV2BridgeClient;

/// Exact native EURC or USDC bridge quote request.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2QuoteRequest {
    /// Source CAIP-2 chain identifier.
    pub source_chain_id: String,
    /// Destination CAIP-2 chain identifier.
    pub destination_chain_id: String,
    /// Source token deployment identifier.
    pub source_token_deployment_id: String,
    /// Destination token deployment identifier.
    pub destination_token_deployment_id: String,
    /// Positive canonical decimal token amount in atomic units.
    pub amount_in: String,
    /// Slippage tolerance in basis points, from 0 through 500.
    pub slippage_bps: u64,
}

/// Provider-selected intermediate source swap.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2SourceSwap {
    /// Whether the provider requires the source-side swap.
    pub required: bool,
    /// Source token deployment identifier.
    pub input_token_deployment_id: String,
    /// Internal source USDC deployment identifier.
    pub intermediate_token_deployment_id: String,
    /// Internal source USDC address or mint.
    pub intermediate_token_address: String,
    /// Provider wire standard (`erc20` or `spl`).
    pub intermediate_token_standard: String,
    /// Internal source USDC decimals.
    pub intermediate_token_decimals: u8,
    /// Unchanged provider number lexeme for the middle amount.
    pub provider_minimum_amount: String,
    /// Provider-selected router kind, or `None` for a direct USDC route.
    pub router_kind: Option<String>,
    /// Provider-selected router or Jupiter address, or `None` for a direct USDC route.
    pub router_address: Option<String>,
}

/// Normalized provider-signed Mayan Swift v2 quote.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2Quote {
    /// Quote discriminator.
    pub quote_kind: String,
    /// Provider discriminator.
    pub provider_id: String,
    /// Source CAIP-2 chain identifier.
    pub source_chain_id: String,
    /// Destination CAIP-2 chain identifier.
    pub destination_chain_id: String,
    /// Source token deployment identifier.
    pub source_token_deployment_id: String,
    /// Destination token deployment identifier.
    pub destination_token_deployment_id: String,
    /// Canonical decimal input amount.
    pub amount_in: String,
    /// Canonical decimal expected destination amount.
    pub expected_amount_out: String,
    /// Canonical decimal provider minimum amount.
    pub minimum_amount_out: String,
    /// Canonical decimal provider minimum received amount.
    pub minimum_received: String,
    /// Canonical decimal absolute deadline.
    pub deadline: String,
    /// Slippage tolerance in basis points.
    pub slippage_bps: u64,
    /// Lowercase 16-byte provider quote ID.
    pub quote_id: String,
    /// Lowercase provider signature.
    pub provider_signature: String,
    /// Internal source-swap dependency disclosure.
    pub source_swap: MayanSwiftV2SourceSwap,
    /// Ordered external dependencies used by the provider route.
    pub dependencies: Vec<String>,
    /// Signature verification disclosure.
    pub quote_verification: String,
    /// Exact selected provider object JSON.
    pub raw_signed_quote_json: String,
}

/// Unsigned EVM transaction returned by Mayan's builder.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanEvmUnsignedTransaction {
    /// Transaction discriminator.
    pub kind: String,
    /// Canonical CAIP-2 Ethereum identifier.
    pub chain_id: String,
    /// Lowercase swapper address.
    pub from: String,
    /// Lowercase provider forwarder.
    pub to: String,
    /// Lowercase provider calldata.
    pub data: String,
    /// Canonical decimal zero value.
    pub value: String,
}

/// Unsigned Solana v0 transaction returned by Mayan's builder.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSolanaUnsignedTransaction {
    /// Transaction discriminator.
    pub kind: String,
    /// Canonical Solana CAIP-2 identifier.
    pub chain_id: String,
    /// Canonical base58 fee payer.
    pub fee_payer: String,
    /// Canonical base64 serialized transaction.
    pub transaction_base64: String,
}

/// Unsigned provider transaction for either reviewed source chain.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub enum MayanSwiftV2UnsignedTransaction {
    /// Ethereum transaction.
    Evm(MayanEvmUnsignedTransaction),
    /// Solana transaction.
    Solana(MayanSolanaUnsignedTransaction),
}

/// Structural validation disclosure for a provider build.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2BuildValidation {
    /// Validation level.
    pub level: String,
    /// The provider signature was not verified locally.
    pub quote_signature_locally_verified: bool,
    /// Full transaction semantics were not verified locally.
    pub transaction_semantics_locally_verified: bool,
    /// Settlement was not verified locally.
    pub settlement_locally_verified: bool,
}

/// Unsigned provider build result.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MayanSwiftV2Build {
    /// Build discriminator.
    pub build_kind: String,
    /// Provider discriminator.
    pub provider_id: String,
    /// Quote embedded in the build.
    pub quote: MayanSwiftV2Quote,
    /// Source CAIP-2 chain identifier.
    pub source_chain_id: String,
    /// Destination CAIP-2 chain identifier.
    pub destination_chain_id: String,
    /// Provider unsigned transaction.
    pub transaction: MayanSwiftV2UnsignedTransaction,
    /// ERC20 allowance requirement for Ethereum source, otherwise `None`.
    pub allowance: Option<MayanSwiftV2Allowance>,
    /// Structural validation disclosure.
    pub validation: MayanSwiftV2BuildValidation,
    /// Exact provider build response JSON.
    pub raw_provider_build_json: String,
}

/// ERC20 allowance requirement for an Ethereum-source build.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2Allowance {
    /// Source token deployment identifier.
    pub token_deployment_id: String,
    /// Lowercase source token address.
    pub token_address: String,
    /// Lowercase swapper address.
    pub owner: String,
    /// Lowercase Mayan Forwarder spender.
    pub spender: String,
    /// Canonical decimal required amount.
    pub required_amount: String,
}

/// Build request containing a previously returned quote.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2BuildRequest {
    /// Provider-signed normalized quote.
    pub quote: MayanSwiftV2Quote,
    /// Source-chain swapper address.
    pub swapper_address: String,
    /// Destination-chain recipient address.
    pub destination_address: String,
    /// Optional source-chain refund address.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refund_address: Option<String>,
}

/// Alias for callers that include `unsigned` in the method name.
pub type MayanSwiftV2BuildUnsignedRequest = MayanSwiftV2BuildRequest;

/// Explorer status request.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2StatusRequest {
    /// Source CAIP-2 chain identifier.
    pub source_chain_id: String,
    /// Source transaction hash or Solana signature.
    pub source_transaction_hash: String,
}

/// Read-only indexed explorer status.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2Status {
    /// Status discriminator.
    pub status_kind: String,
    /// Provider discriminator.
    pub provider_id: String,
    /// Source CAIP-2 chain identifier.
    pub source_chain_id: String,
    /// Normalized source transaction hash or signature.
    pub source_transaction_hash: String,
    /// Coarse mapped status.
    pub state: String,
    /// Provider client status string.
    pub provider_client_status: String,
    /// Optional provider status string.
    pub provider_status: Option<String>,
    /// Indexed-status disclosure.
    pub status_verification: String,
    /// Exact provider status response JSON.
    pub raw_provider_status_json: String,
}

/// Alias for callers that use a result suffix.
pub type MayanSwiftV2QuoteResult = Vec<MayanSwiftV2Quote>;

/// Alias for callers that use a result suffix.
pub type MayanSwiftV2BuildResult = MayanSwiftV2Build;

/// Alias for callers that use a result suffix.
pub type MayanSwiftV2StatusResult = MayanSwiftV2Status;

/// Alias for the standalone bridge client.
pub type BridgeClient = MayanSwiftV2BridgeClient;
