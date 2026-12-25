//! Public requests, plans, evidence, and results of the local build, and the constants it checks against.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::bridge::{MayanSwiftV2Allowance, MayanSwiftV2Quote, MayanSwiftV2UnsignedTransaction};

pub(super) use crate::bridge::{
    ETHEREUM_CHAIN_ID, ETHEREUM_FORWARDER, SOLANA_CHAIN_ID, SOLANA_JUPITER_V6, SOLANA_SWIFT_PROGRAM,
};

pub(super) const MAYAN_REFERENCE_COMMIT: &str = "c4c98031aaad9264d17630d7b4de0cb18688cf78";
pub(super) const MAYAN_ORACLE_SDK_VERSION: &str = "15_2_2";
pub(super) const ETHEREUM_FORWARDER_PROVIDER: &str = "0x337685fdaB40D39bd02028545a4FfA7D287cC3E2";
pub(super) const SOLANA_TOKEN_PROGRAM: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
pub(super) const SOLANA_ASSOCIATED_TOKEN_PROGRAM: &str =
    "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
pub(super) const SOLANA_SYSTEM_PROGRAM: &str = "11111111111111111111111111111111";
pub(super) const SOLANA_SYSVAR_RENT: &str = "SysvarRent111111111111111111111111111111111";
pub(super) const SOLANA_COMPUTE_BUDGET_PROGRAM: &str =
    "ComputeBudget111111111111111111111111111111";
pub(super) const SOLANA_CPI_PROXY_PROGRAM: &str = "D8C8iW6zmoKg5TRr8nQ7h14TMWqQX8FiBdj2ju5MF3wa";
pub(super) const SOLANA_ANCHOR_EVENT_AUTHORITY: &str =
    "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf";
pub(super) const SOLANA_FEE_MANAGER_PROGRAM: &str = "5VtQHnhs2pfVEr68qQsbTRwKh4JV5GTu9mBHgHFxpHeQ";
pub(super) const SOLANA_MAINNET_GENESIS_HASH: &str = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
pub(super) const SOLANA_MAYAN_LOOKUP_TABLE: &str = "Ff3yi1meWQQ19VPZMzGg6H8JQQeRudiV7QtVtyzJyoht";
pub(super) const SOLANA_ADDRESS_LOOKUP_TABLE_OWNER: &str =
    "AddressLookupTab1e1111111111111111111111111";
pub(super) const SOLANA_ROUTE_V2_DISCRIMINATOR: &str = "bb64facc31c4af14";
/// The programs that a route may name. A program can call only the programs that its instruction
/// names, so no exchange of a route can use the wallet's signature anywhere else.
pub(super) const SOLANA_ROUTE_PROGRAMS: [&str; 4] = [
    SOLANA_TOKEN_PROGRAM,
    SOLANA_JUPITER_V6,
    "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc", // Orca Whirlpool
    "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", // Raydium CLMM
];
/// Compares accounts with given values, and writes nothing. Nobody can change this program.
pub(super) const SOLANA_LIGHTHOUSE_PROGRAM: &str = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
/// How much of each account of a route is read. A token account has 165 bytes.
pub(super) const SOLANA_ACCOUNT_READ_BYTES: usize = 1024;
/// What an order may take of the wallet's SOL, for the rent of its accounts and the fees.
pub(super) const SOLANA_LAMPORT_BUDGET: u64 = 10_000_000;
/// Chainlink EUR / USD on Ethereum. A new value comes at least once a day.
pub(super) const ETHEREUM_EURO_PRICE_FEED: &str = "0xb49f677943bc038e9857d61e7d053caa2c1734c1";
pub(super) const ETHEREUM_PRICE_MAX_AGE_SECONDS: u64 = 90_000;
/// Pyth EURC / USD on Solana. A new value comes about every minute.
pub(super) const SOLANA_EURC_PRICE_ACCOUNT: &str = "HyBsZY1UiGttbQ3ppBmnFVss9rmDAEvEbtYxdfjNAqBZ";
pub(super) const SOLANA_EURC_PRICE_FEED: &str =
    "76fa85158bf14ede77087fe3ae472f66213f6ea2f5b411cb2de472794990fa5c";
pub(super) const SOLANA_PYTH_RECEIVER_PROGRAM: &str = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
pub(super) const SOLANA_PRICE_MAX_AGE_SECONDS: u64 = 3_600;
/// How far below the price the least USDC may be, beside the slippage that the caller chose.
pub(super) const PRICE_ALLOWANCE_BPS: u64 = 100;
/// How long an order may lock the tokens. The provider's own orders last less than an hour.
pub(super) const MAX_ORDER_SECONDS: u64 = 86_400;
/// What a refund may cost beside the share that the caller already agreed to lose: 10 USDC.
pub(super) const REFUND_FEE_ALLOWANCE: u128 = 10_000_000;
pub(super) const SOLANA_INIT_ORDER_DISCRIMINATOR: &str = "204c290c27a284db";
pub(super) const MAX_ROUTER_CALLDATA_BYTES: usize = 16_384;
pub(super) const MAX_SOLANA_SWAP_ACCOUNTS: usize = 64;
pub(super) const MAX_SOLANA_SWAP_DATA_BYTES: usize = 4096;
pub(super) const MAX_LOOKUP_TABLES: usize = 8;
pub(super) const MAX_LOOKUP_TABLE_ADDRESSES: usize = 256;
pub(super) const MAX_SOLANA_TRANSACTION_BYTES: usize = 1232;
pub(super) const UINT64_MAX: u128 = u64::MAX as u128;

/// Local source-swap preparation context.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2LocalContext {
    /// Previously validated hosted quote.
    pub quote: MayanSwiftV2Quote,
    /// Public source-chain swapper address.
    pub swapper_address: String,
    /// Public destination-chain recipient address.
    pub destination_address: String,
    /// Fresh caller-supplied 16-byte order nonce.
    pub order_nonce: String,
}

/// Account metadata in a source-swap instruction.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2LocalSourceSwapInstructionAccount {
    /// Account public key.
    pub pubkey: String,
    /// Whether the account is a signer.
    pub is_signer: bool,
    /// Whether the account is writable.
    pub is_writable: bool,
}

/// A validated source-swap instruction.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2LocalSourceSwapInstruction {
    /// Program public key.
    pub program_id: String,
    /// Ordered account metadata.
    pub accounts: Vec<MayanSwiftV2LocalSourceSwapInstructionAccount>,
    /// Base64 instruction data.
    pub data_base64: String,
}

/// Direct source-swap plan variant.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum MayanSwiftV2LocalSourceSwapPlan {
    /// No source-side conversion is required.
    None {},
    /// Ethereum EURC source conversion.
    EvmRouter {
        /// Validated router address.
        #[serde(rename = "routerAddress")]
        router_address: String,
        /// Validated router calldata.
        #[serde(rename = "calldata")]
        calldata: String,
        /// SHA-256 of the exact provider response body.
        #[serde(rename = "rawResponseSha256")]
        raw_response_sha256: String,
        /// Exact provider response body.
        #[serde(rename = "rawProviderSourceSwapJson")]
        raw_provider_source_swap_json: String,
    },
    /// Solana EURC source conversion.
    SolanaJupiterV6 {
        /// Ordered provider instructions before Swift initialization.
        #[serde(rename = "instructions")]
        instructions: Vec<MayanSwiftV2LocalSourceSwapInstruction>,
        /// Provider address lookup table addresses.
        #[serde(rename = "addressLookupTableAddresses")]
        address_lookup_table_addresses: Vec<String>,
        /// SHA-256 of the exact provider response body.
        #[serde(rename = "rawResponseSha256")]
        raw_response_sha256: String,
        /// Exact provider response body.
        #[serde(rename = "rawProviderSourceSwapJson")]
        raw_provider_source_swap_json: String,
    },
}

/// Prepared local source-swap plan.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2SourceSwapPlan {
    /// Plan discriminator.
    pub plan_kind: String,
    /// Provider discriminator.
    pub provider_id: String,
    /// Canonical bridge capability identifier.
    pub capability_id: String,
    /// Source chain identifier.
    pub source_chain_id: String,
    /// Destination chain identifier.
    pub destination_chain_id: String,
    /// Source token deployment identifier.
    pub source_token_deployment_id: String,
    /// Destination token deployment identifier.
    pub destination_token_deployment_id: String,
    /// Provider quote identifier.
    pub quote_id: String,
    /// SHA-256 of the exact hosted quote JSON.
    pub raw_quote_sha256: String,
    /// Caller-supplied order nonce.
    pub order_nonce: String,
    /// Normalized public source address.
    pub swapper_address: String,
    /// Normalized public destination address.
    pub destination_address: String,
    /// Keccak-256 Swift order hash.
    pub order_hash: String,
    /// SHA-256 quote/context binding hash.
    pub quote_binding_hash: String,
    /// Exact six-decimal intermediate minimum.
    pub minimum_intermediate_amount: String,
    /// Closed source-swap union.
    pub source_swap: MayanSwiftV2LocalSourceSwapPlan,
    /// SHA-256 plan binding hash.
    pub plan_hash: String,
}

/// Local build request containing a previously prepared plan.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2LocalBuildRequest {
    /// Hosted normalized quote.
    pub quote: MayanSwiftV2Quote,
    /// Public source-chain swapper address.
    pub swapper_address: String,
    /// Public destination-chain recipient address.
    pub destination_address: String,
    /// Fresh caller-supplied order nonce.
    pub order_nonce: String,
    /// Prepared source-swap plan.
    pub source_swap_plan: MayanSwiftV2SourceSwapPlan,
}

/// EVM source RPC code evidence.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2LocalEvmCodeEvidence {
    /// Contract address.
    pub address: String,
    /// Keccak-256 of bytecode.
    pub keccak256: String,
}

/// EVM source RPC evidence.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2LocalEvmRpcEvidence {
    /// Evidence discriminator.
    pub kind: String,
    /// Confirmed Ethereum chain ID.
    pub rpc_chain_id: String,
    /// Ordered target code observations.
    pub code: Vec<MayanSwiftV2LocalEvmCodeEvidence>,
}

/// Solana lookup-table evidence.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2LocalSolanaRpcLookupTableEvidence {
    /// Lookup table address.
    pub address: String,
    /// SHA-256 of the exact account data.
    pub data_sha256: String,
}

/// Solana source RPC evidence.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2LocalSolanaRpcEvidence {
    /// Evidence discriminator.
    pub kind: String,
    /// Confirmed Solana mainnet genesis hash.
    pub genesis_hash: String,
    /// Blockhash context slot.
    pub blockhash_context_slot: String,
    /// Lookup-table account context slot.
    pub account_context_slot: String,
    /// Recent blockhash.
    pub recent_blockhash: String,
    /// Last valid block height.
    pub last_valid_block_height: String,
    /// Ordered lookup-table evidence.
    pub lookup_tables: Vec<MayanSwiftV2LocalSolanaRpcLookupTableEvidence>,
}

/// Source RPC evidence for either source chain.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub enum MayanSwiftV2LocalSourceRpcEvidence {
    /// Ethereum evidence.
    Evm(MayanSwiftV2LocalEvmRpcEvidence),
    /// Solana evidence.
    Solana(MayanSwiftV2LocalSolanaRpcEvidence),
}

/// Local construction metadata.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2LocalConstruction {
    /// Construction mode.
    pub mode: String,
    /// Pinned reference source commit.
    pub reference_commit: String,
    /// Caller-supplied order nonce.
    pub order_nonce: String,
    /// Keccak-256 order hash.
    pub order_hash: String,
    /// Exact six-decimal intermediate minimum.
    pub minimum_intermediate_amount: String,
    /// Local effective dependencies.
    pub effective_dependencies: Vec<String>,
    /// Sanitized source RPC evidence.
    pub source_rpc_evidence: MayanSwiftV2LocalSourceRpcEvidence,
}

/// Local build validation disclosure.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MayanSwiftV2LocalBuildValidation {
    /// Validation level.
    pub level: String,
    /// Provider quote signature remains unverified.
    pub quote_signature_locally_verified: bool,
    /// Local plan/hash binding was checked.
    pub plan_binding_locally_verified: bool,
    /// Transaction bytes were constructed locally.
    pub transaction_bytes_locally_constructed: bool,
    /// Settlement remains unverified.
    pub settlement_locally_verified: bool,
}

/// Locally constructed unsigned build.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MayanSwiftV2LocalBuild {
    /// Build discriminator.
    pub build_kind: String,
    /// Provider discriminator.
    pub provider_id: String,
    /// Canonical capability identifier.
    pub capability_id: String,
    /// Original hosted quote, unchanged.
    pub quote: MayanSwiftV2Quote,
    /// Source chain identifier.
    pub source_chain_id: String,
    /// Destination chain identifier.
    pub destination_chain_id: String,
    /// Validated source-swap plan.
    pub source_swap_plan: MayanSwiftV2SourceSwapPlan,
    /// Locally constructed unsigned transaction.
    pub transaction: MayanSwiftV2UnsignedTransaction,
    /// Source-token allowance requirement for EVM sources.
    pub allowance: Option<MayanSwiftV2Allowance>,
    /// Local construction metadata.
    pub construction: MayanSwiftV2LocalConstruction,
    /// Local validation disclosure.
    pub validation: MayanSwiftV2LocalBuildValidation,
}

#[derive(Clone, Debug)]
pub(super) struct ParsedLocalQuote {
    pub(super) raw: Value,
    pub(super) minimum_intermediate_amount: String,
    pub(super) mode: u8,
    pub(super) cancel_fee: u64,
    pub(super) refund_fee: u64,
    pub(super) submit_fee: u64,
    pub(super) suggested_priority_fee: Option<u64>,
}

#[derive(Clone, Debug)]
pub(super) struct LocalLookupTable {
    pub(super) address: String,
    pub(super) addresses: Vec<String>,
}
