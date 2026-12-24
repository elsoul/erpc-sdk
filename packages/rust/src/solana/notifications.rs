//! What the Solana subscriptions with a method of their own take and give.

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

/// A notification of [`slot_subscribe`](super::SolanaSubscriptions::slot_subscribe).
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SolanaSlotNotification {
    /// Slot that the node has begun to process.
    pub slot: u64,
    /// Parent of the slot.
    pub parent: u64,
    /// Root slot of the node.
    pub root: u64,
}

/// The transactions that [`logs_subscribe`](super::SolanaSubscriptions::logs_subscribe) reports.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SolanaLogsFilter {
    /// Every transaction except simple votes.
    All,
    /// Every transaction, with simple votes.
    AllWithVotes,
    /// Every transaction that mentions this address. A node takes one address.
    Mentions(Vec<String>),
}

/// The value of a notification of [`logs_subscribe`](super::SolanaSubscriptions::logs_subscribe).
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SolanaTransactionLogs {
    /// Signature of the transaction.
    pub signature: String,
    /// Why the transaction failed, or `None` when it succeeded.
    #[serde(deserialize_with = "transaction_error")]
    pub err: Option<Value>,
    /// Log lines of the transaction.
    pub logs: Vec<String>,
}

/// The value of a notification of
/// [`signature_subscribe`](super::SolanaSubscriptions::signature_subscribe).
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum SolanaSignatureResult {
    /// The node only reports that it has the transaction, which the option
    /// `enableReceivedNotification` asks for. The result comes later.
    #[serde(rename = "receivedSignature")]
    Received,
    /// The transaction was processed.
    #[serde(untagged)]
    Processed {
        /// Why the transaction failed, or `None` when it succeeded.
        #[serde(deserialize_with = "transaction_error")]
        err: Option<Value>,
    },
}

/// An account.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SolanaAccount {
    /// Balance in lamports.
    pub lamports: u64,
    /// Program that owns the account.
    pub owner: String,
    /// Data in the encoding that the options ask for. With `base64`, it is an array of the
    /// text and `"base64"`.
    pub data: Value,
    /// Whether the account is a program.
    pub executable: bool,
    /// Epoch at which the account owes rent.
    pub rent_epoch: u64,
    /// Length of the data in bytes, when the node reports it.
    pub space: Option<u64>,
}

/// The value of a notification of
/// [`program_subscribe`](super::SolanaSubscriptions::program_subscribe).
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SolanaKeyedAccount {
    /// Address of the account.
    pub pubkey: String,
    /// The account after the change.
    pub account: SolanaAccount,
}

/// Reads an `err` that has to be there. Without it, nobody knows that the transaction succeeded.
fn transaction_error<'de, D: Deserializer<'de>>(source: D) -> Result<Option<Value>, D::Error> {
    Option::deserialize(source)
}
