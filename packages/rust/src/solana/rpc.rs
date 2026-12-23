//! Standard Solana JSON-RPC.

use std::{collections::HashMap, ops::Deref, sync::Arc};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    PendingRpcRequest, Result, RpcNamespace,
    rpc::{BatchPolicy, HttpJsonRpcTransport},
};

/// Solana commitment level.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SolanaCommitment {
    /// Confirmed by a supermajority of the cluster.
    Confirmed,
    /// Finalized by the cluster.
    Finalized,
    /// Processed by the connected node.
    Processed,
}

/// Solana account or transaction encoding.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum SolanaEncoding {
    /// Base58 encoding.
    #[serde(rename = "base58")]
    Base58,
    /// Base64 encoding.
    #[serde(rename = "base64")]
    Base64,
    /// Zstandard-compressed base64 encoding.
    #[serde(rename = "base64+zstd")]
    Base64Zstd,
    /// Parsed JSON encoding.
    #[serde(rename = "jsonParsed")]
    JsonParsed,
}

/// Standard Solana response context.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SolanaContext {
    /// RPC software API version when supplied.
    pub api_version: Option<String>,
    /// Context slot.
    pub slot: u64,
}

/// Value wrapped with a Solana response context.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct SolanaContextResult<T> {
    /// Response context.
    pub context: SolanaContext,
    /// Method result.
    pub value: T,
}

/// Priority fee estimate with forward-compatible additional fields.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PriorityFeeEstimate {
    /// Estimated priority fee.
    pub priority_fee_estimate: f64,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// Standard Solana JSON-RPC namespace.
#[derive(Clone)]
pub struct SolanaRpcClient {
    namespace: RpcNamespace,
}

impl SolanaRpcClient {
    pub(super) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            namespace: RpcNamespace::new(transport, BatchPolicy::SolanaStandard),
        }
    }
}

impl Deref for SolanaRpcClient {
    type Target = RpcNamespace;

    fn deref(&self) -> &Self::Target {
        &self.namespace
    }
}

macro_rules! solana_no_params {
    ($(($name:ident, $wire:literal, $result:ty)),* $(,)?) => {
        impl SolanaRpcClient {
            $(
                #[doc = concat!("Creates a pending `", $wire, "` request.")]
                #[must_use]
                pub fn $name(&self) -> PendingRpcRequest<$result> {
                    self.namespace.request($wire, Vec::<Value>::new()).expect("empty parameters serialize")
                }
            )*
        }
    };
}

macro_rules! solana_with_params {
    ($(($name:ident, $wire:literal, $result:ty)),* $(,)?) => {
        impl SolanaRpcClient {
            $(
                #[doc = concat!("Creates a pending `", $wire, "` request from positional parameters.")]
                pub fn $name<P: Serialize>(&self, params: P) -> Result<PendingRpcRequest<$result>> {
                    self.namespace.request($wire, params)
                }
            )*
        }
    };
}

solana_no_params!(
    (get_cluster_nodes, "getClusterNodes", Value),
    (get_epoch_schedule, "getEpochSchedule", Value),
    (get_first_available_block, "getFirstAvailableBlock", u64),
    (get_genesis_hash, "getGenesisHash", String),
    (get_health, "getHealth", String),
    (get_highest_snapshot_slot, "getHighestSnapshotSlot", Value),
    (get_identity, "getIdentity", Value),
    (get_inflation_rate, "getInflationRate", Value),
    (get_max_retransmit_slot, "getMaxRetransmitSlot", u64),
    (get_max_shred_insert_slot, "getMaxShredInsertSlot", u64),
    (get_version, "getVersion", Value),
    (minimum_ledger_slot, "minimumLedgerSlot", u64),
);

solana_with_params!(
    (get_account_info, "getAccountInfo", SolanaContextResult<Option<Value>>),
    (get_balance, "getBalance", SolanaContextResult<u64>),
    (get_block, "getBlock", Option<Value>),
    (get_block_commitment, "getBlockCommitment", Value),
    (get_block_height, "getBlockHeight", u64),
    (get_block_production, "getBlockProduction", Value),
    (get_block_time, "getBlockTime", Option<i64>),
    (get_blocks, "getBlocks", Vec<u64>),
    (get_blocks_with_limit, "getBlocksWithLimit", Vec<u64>),
    (get_epoch_info, "getEpochInfo", Value),
    (get_fee_for_message, "getFeeForMessage", SolanaContextResult<Option<u64>>),
    (get_inflation_governor, "getInflationGovernor", Value),
    (get_inflation_reward, "getInflationReward", Value),
    (get_largest_accounts, "getLargestAccounts", Value),
    (get_latest_blockhash, "getLatestBlockhash", Value),
    (get_leader_schedule, "getLeaderSchedule", Option<Value>),
    (
        get_minimum_balance_for_rent_exemption,
        "getMinimumBalanceForRentExemption",
        u64
    ),
    (get_multiple_accounts, "getMultipleAccounts", SolanaContextResult<Value>),
    (get_parsed_transaction, "getParsedTransaction", Option<Value>),
    (
        get_priority_fee_estimate,
        "getPriorityFeeEstimate",
        PriorityFeeEstimate
    ),
    (get_program_accounts, "getProgramAccounts", Value),
    (get_program_accounts_v2, "getProgramAccountsV2", Value),
    (get_recent_performance_samples, "getRecentPerformanceSamples", Value),
    (
        get_recent_prioritization_fees,
        "getRecentPrioritizationFees",
        Value
    ),
    (get_signature_statuses, "getSignatureStatuses", Value),
    (get_signatures_for_address, "getSignaturesForAddress", Value),
    (get_slot, "getSlot", u64),
    (get_slot_leader, "getSlotLeader", String),
    (get_slot_leaders, "getSlotLeaders", Vec<String>),
    (
        get_stake_minimum_delegation,
        "getStakeMinimumDelegation",
        SolanaContextResult<u64>
    ),
    (get_supply, "getSupply", Value),
    (get_token_account_balance, "getTokenAccountBalance", Value),
    (
        get_token_accounts_by_delegate,
        "getTokenAccountsByDelegate",
        Value
    ),
    (get_token_accounts_by_owner, "getTokenAccountsByOwner", Value),
    (get_token_largest_accounts, "getTokenLargestAccounts", Value),
    (get_token_supply, "getTokenSupply", Value),
    (get_transaction, "getTransaction", Option<Value>),
    (get_transaction_count, "getTransactionCount", u64),
    (get_vote_accounts, "getVoteAccounts", Value),
    (
        is_blockhash_valid,
        "isBlockhashValid",
        SolanaContextResult<bool>
    ),
    (request_airdrop, "requestAirdrop", String),
    (send_transaction, "sendTransaction", String),
    (simulate_transaction, "simulateTransaction", Value),
);
