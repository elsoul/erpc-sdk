//! Indexed address history RPC.

use std::{collections::HashMap, ops::Deref, sync::Arc};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{namespace::namespace_client, rpc::SolanaCommitment};
use crate::{
    PendingRpcRequest, Result, RpcNamespace,
    rpc::{BatchPolicy, HttpJsonRpcTransport},
};

/// Numeric range filter for indexed history.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct NumericFilter {
    /// Equal to.
    pub eq: Option<f64>,
    /// Greater than.
    pub gt: Option<f64>,
    /// Greater than or equal to.
    pub gte: Option<f64>,
    /// Less than.
    pub lt: Option<f64>,
    /// Less than or equal to.
    pub lte: Option<f64>,
}

/// Options for indexed address transactions.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressTransactionsOptions {
    /// Return signatures before this signature.
    pub before: Option<String>,
    /// Requested commitment.
    pub commitment: Option<SolanaCommitment>,
    /// Transaction encoding.
    pub encoding: Option<String>,
    /// Additional indexed filters.
    pub filters: Option<HashMap<String, Value>>,
    /// Maximum item count.
    pub limit: Option<u64>,
    /// Maximum supported transaction version.
    pub max_supported_transaction_version: Option<u64>,
    /// Opaque pagination token.
    pub pagination_token: Option<String>,
    /// Sort order.
    pub sort_order: Option<String>,
    /// Transaction detail level.
    pub transaction_details: Option<String>,
    /// Return signatures up to this signature.
    pub until: Option<String>,
}

/// One indexed address transaction.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressTransaction {
    /// Block time.
    pub block_time: Option<i64>,
    /// Confirmation status.
    pub confirmation_status: SolanaCommitment,
    /// Transaction error.
    pub err: Value,
    /// Memo when present.
    pub memo: Option<String>,
    /// Transaction metadata when requested.
    pub meta: Option<Value>,
    /// Transaction signature.
    pub signature: String,
    /// Slot.
    pub slot: u64,
    /// Transaction body when requested.
    pub transaction: Option<Value>,
    /// Index within the block.
    pub transaction_index: u64,
    /// Transaction version when supplied.
    pub version: Option<Value>,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// Paginated indexed address transactions.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressTransactionPage {
    /// Transactions.
    pub data: Vec<AddressTransaction>,
    /// Next pagination token.
    pub pagination_token: Option<String>,
    /// Earliest slot or time in the current window.
    pub window_start: Option<i64>,
}

/// Direction for an indexed transfer query.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AddressTransferDirection {
    /// Transfers in either direction.
    Any,
    /// Incoming transfers.
    In,
    /// Outgoing transfers.
    Out,
}

/// Numeric filters for indexed transfers.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressTransferFilters {
    /// Amount filter.
    pub amount: Option<NumericFilter>,
    /// Block-time filter.
    pub block_time: Option<NumericFilter>,
    /// Slot filter.
    pub slot: Option<NumericFilter>,
}

/// Options for indexed address transfers.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressTransfersOptions {
    /// Requested commitment.
    pub commitment: Option<SolanaCommitment>,
    /// Transfer direction.
    pub direction: Option<AddressTransferDirection>,
    /// Numeric filters.
    pub filters: Option<AddressTransferFilters>,
    /// Maximum item count.
    pub limit: Option<u64>,
    /// Optional mint filter.
    pub mint: Option<String>,
    /// Opaque pagination token.
    pub pagination_token: Option<String>,
    /// Native transfer projection mode.
    pub sol_mode: Option<String>,
    /// Sort order.
    pub sort_order: Option<String>,
    /// Counterparty filter.
    pub with: Option<String>,
}

/// Indexed transfer operation.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum AddressTransferType {
    /// Token burn.
    #[serde(rename = "burn")]
    Burn,
    /// Account owner change.
    #[serde(rename = "changeOwner")]
    ChangeOwner,
    /// Token mint.
    #[serde(rename = "mint")]
    Mint,
    /// Token or native transfer.
    #[serde(rename = "transfer")]
    Transfer,
    /// Native token unwrap.
    #[serde(rename = "unwrap")]
    Unwrap,
    /// Withheld fee withdrawal.
    #[serde(rename = "withdrawWithheldFee")]
    WithdrawWithheldFee,
    /// Native token wrap.
    #[serde(rename = "wrap")]
    Wrap,
}

/// One indexed address transfer.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressTransfer {
    /// Integer amount string.
    pub amount: String,
    /// Block time.
    pub block_time: Option<i64>,
    /// Confirmation status.
    pub confirmation_status: SolanaCommitment,
    /// Mint decimals.
    pub decimals: u8,
    /// Integer fee amount.
    pub fee_amount: Option<String>,
    /// Display fee amount.
    pub fee_ui_amount: Option<String>,
    /// Source token account.
    pub from_token_account: Option<String>,
    /// Source user account.
    pub from_user_account: Option<String>,
    /// Inner instruction index.
    pub inner_instruction_idx: u64,
    /// Instruction index.
    pub instruction_idx: u64,
    /// Mint address for token transfers.
    pub mint: Option<String>,
    /// Transaction signature.
    pub signature: String,
    /// Slot.
    pub slot: u64,
    /// Destination token account.
    pub to_token_account: Option<String>,
    /// Destination user account.
    pub to_user_account: Option<String>,
    /// Transaction index.
    pub transaction_idx: u64,
    /// Transfer operation.
    #[serde(rename = "type")]
    pub transfer_type: AddressTransferType,
    /// Display amount.
    pub ui_amount: String,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// Paginated indexed address transfers.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressTransferPage {
    /// Transfers.
    pub data: Vec<AddressTransfer>,
    /// Next pagination token.
    pub pagination_token: Option<String>,
    /// Earliest slot or time in the current window.
    pub window_start: Option<i64>,
}

namespace_client!(
    SolanaHistoryClient,
    BatchPolicy::Any,
    (
        get_transactions_for_address,
        "getTransactionsForAddress",
        Option<AddressTransactionPage>
    ),
    (
        get_transfers_by_address,
        "getTransfersByAddress",
        AddressTransferPage
    ),
);
