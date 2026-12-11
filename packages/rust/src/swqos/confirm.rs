//! Reads whether a sent transaction landed, through the Solana JSON-RPC
//! client (`getSignatureStatuses` and `isBlockhashValid`, reads only).

use std::time::Duration;

use serde_json::{Value, json};

use super::{
    SendReceipt,
    check::CheckedTransaction,
    error::{ConfirmError, SwqosError},
};

/// The most slots the status read that finds no transaction may follow the
/// last read that found its blockhash valid, for the missing status to show
/// that it never landed: `MAX_RECENT_BLOCKHASHES` (the roots a status cache
/// keeps) minus `MAX_PROCESSING_AGE` (the blocks a blockhash stays valid),
/// from `solana-clock`.
const EXPIRY_PROOF_SLOTS: u64 = 150;

/// Whether reads that found the blockhash valid at processed commitment in
/// the bank at `valid_at`, then expired in the finalized bank at
/// `finalized_at`, and then, searching transaction history, no status for
/// the transaction in the bank at `status_at`, show that it never landed and
/// can no longer land. Each read can be answered by a different RPC node, so
/// the banks must be in that order, and the status read at most
/// [`EXPIRY_PROOF_SLOTS`] after the valid read.
fn proves_expiry(valid_at: u64, finalized_at: u64, status_at: u64) -> bool {
    (valid_at..=status_at).contains(&finalized_at)
        && status_at <= valid_at.saturating_add(EXPIRY_PROOF_SLOTS)
}

/// Commitment level a landing must reach.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[non_exhaustive]
pub enum SwqosCommitment {
    /// Processed by the node the RPC reads from.
    Processed,
    /// Voted on by a supermajority.
    #[default]
    Confirmed,
    /// Rooted.
    Finalized,
}

impl SwqosCommitment {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Processed => "processed",
            Self::Confirmed => "confirmed",
            Self::Finalized => "finalized",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        match value {
            "processed" => Some(Self::Processed),
            "confirmed" => Some(Self::Confirmed),
            "finalized" => Some(Self::Finalized),
            _ => None,
        }
    }
}

/// Options for [`SolanaClient::swqos_confirm`](crate::SolanaClient::swqos_confirm).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[must_use]
pub struct ConfirmOptions {
    /// Level the landing must reach (default confirmed).
    pub commitment: SwqosCommitment,
    /// Total time to keep reading (default 90 seconds). An expired
    /// blockhash can be proven only once the finalized bank is more than
    /// 150 blocks past the blockhash's block, so a shorter timeout usually
    /// ends in [`Landing::TimedOut`] before expiry can be shown.
    pub timeout: Duration,
    /// Time between reads (default 400 milliseconds).
    pub poll_interval: Duration,
    /// Time from the first read during which a blockhash the RPC does not
    /// know is not taken as expired (default 5 seconds). The RPC node can
    /// trail the node the blockhash was fetched from.
    pub initial_timeout: Duration,
}

impl Default for ConfirmOptions {
    fn default() -> Self {
        Self {
            commitment: SwqosCommitment::Confirmed,
            timeout: Duration::from_secs(90),
            poll_interval: Duration::from_millis(400),
            initial_timeout: Duration::from_secs(5),
        }
    }
}

/// What a landing read found.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub enum Landing {
    /// The transaction landed and succeeded.
    Landed {
        /// Slot it landed in.
        slot: u64,
        /// Commitment it has reached.
        commitment: SwqosCommitment,
    },
    /// The transaction landed and failed; its fee was charged.
    Failed {
        /// Slot it landed in.
        slot: u64,
        /// Commitment it has reached.
        commitment: SwqosCommitment,
        /// The transaction error as the RPC returned it.
        error: Value,
    },
    /// Its blockhash expired and it never landed; it can no longer land.
    ///
    /// Reported only when this read never saw the transaction and, in this
    /// order: a read at processed commitment found the blockhash valid, a
    /// later read found it expired in the finalized bank, and the status read
    /// that follows, searching transaction history, found no status. The
    /// finalized bank is never abandoned and every later block is built on
    /// it, so a blockhash expired there stays expired, and a landing before
    /// it is in the transaction history or the RPC's recent status cache.
    /// Each read can be answered by a different RPC node, so the banks must
    /// be no older than the read before, and the status read at most 150
    /// slots after the last valid read. Until then the read goes on, and it
    /// ends in [`Landing::TimedOut`] if time runs out first, as it does when
    /// the blockhash is already expired when the read starts.
    ///
    /// This assumes the RPC node has caught up with the cluster's finalized
    /// chain.
    ///
    /// Never reported for a durable-nonce transaction, which can land until
    /// its nonce advances; reading one ends in [`Landing::TimedOut`] instead.
    BlockhashExpired,
    /// Time ran out before any of the above.
    TimedOut {
        /// The slot it was seen in below the requested commitment, if any.
        seen_in_slot: Option<u64>,
    },
}

/// The signature and blockhash a landing read needs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LandingQuery {
    /// First signature in base58.
    pub signature: String,
    /// Recent blockhash in base58.
    pub recent_blockhash: String,
    /// Whether the transaction uses a durable nonce
    /// ([`CheckedTransaction::uses_durable_nonce`]); its blockhash field is
    /// then the nonce value and is not read for expiry.
    pub uses_durable_nonce: bool,
}

impl From<&SendReceipt> for LandingQuery {
    fn from(receipt: &SendReceipt) -> Self {
        receipt.transaction().into()
    }
}

impl From<&CheckedTransaction> for LandingQuery {
    fn from(transaction: &CheckedTransaction) -> Self {
        Self {
            signature: transaction.signature(),
            recent_blockhash: transaction.recent_blockhash(),
            uses_durable_nonce: transaction.uses_durable_nonce(),
        }
    }
}

enum Status {
    /// No status, read from the bank at `slot`.
    Unknown { slot: u64 },
    Seen {
        slot: u64,
        commitment: SwqosCommitment,
        error: Option<Value>,
    },
}

/// The landing `status` reports once it has reached `wanted`; a status below
/// `wanted` is kept in `seen_in_slot`.
fn settle(
    status: Status,
    wanted: SwqosCommitment,
    seen_in_slot: &mut Option<u64>,
) -> Option<Landing> {
    match status {
        Status::Seen {
            slot,
            commitment,
            error,
        } if commitment >= wanted => Some(match error {
            None => Landing::Landed { slot, commitment },
            Some(error) => Landing::Failed {
                slot,
                commitment,
                error,
            },
        }),
        Status::Seen { slot, .. } => {
            *seen_in_slot = Some(slot);
            None
        }
        Status::Unknown { .. } => None,
    }
}

impl crate::SolanaClient {
    /// Reads whether a transaction sent through SWQoS Premium landed, until
    /// it lands, fails, its blockhash expires, or `options.timeout` passes.
    ///
    /// Only reads (`getSignatureStatuses`, `isBlockhashValid`) are made; the
    /// transaction is never sent again. An RPC error ends the read. The
    /// blockhash is read only for a transaction that does not use a durable
    /// nonce, only once `options.initial_timeout` has passed, and only while
    /// the transaction has not been seen. It counts as expired only after a
    /// read at processed commitment found it valid, a later read found it
    /// expired in the finalized bank, and the status read that follows,
    /// searching transaction history (`searchTransactionHistory: true`),
    /// found no status, from banks in that order with the status read at most
    /// 150 slots after the last valid read ([`Landing::BlockhashExpired`]).
    /// This assumes the RPC node has caught up with the cluster's finalized
    /// chain. That status read needs an RPC that keeps transaction history;
    /// one that does not answers it with an error, which ends the read. A
    /// status it finds is reported like any other.
    pub async fn swqos_confirm(
        &self,
        sent: impl Into<LandingQuery>,
        options: ConfirmOptions,
    ) -> Result<Landing, SwqosError> {
        let query = sent.into();
        let started = tokio::time::Instant::now();
        let deadline = started + options.timeout;
        let mut seen_in_slot = None;
        let mut valid_at_slot = None;
        loop {
            let status = self.swqos_status(&query.signature, false).await?;
            if let Some(landing) = settle(status, options.commitment, &mut seen_in_slot) {
                return Ok(landing);
            }
            if seen_in_slot.is_none()
                && !query.uses_durable_nonce
                && started.elapsed() >= options.initial_timeout
            {
                let blockhash = &query.recent_blockhash;
                let (valid, read_at) = self
                    .swqos_blockhash_valid(blockhash, SwqosCommitment::Processed)
                    .await?;
                if valid {
                    valid_at_slot = Some(read_at);
                } else if let Some(valid_at) = valid_at_slot {
                    let (finalized_valid, finalized_at) = self
                        .swqos_blockhash_valid(blockhash, SwqosCommitment::Finalized)
                        .await?;
                    // Only a status read that can complete the proof is made.
                    if !finalized_valid && proves_expiry(valid_at, finalized_at, finalized_at) {
                        // It may have landed just before the blockhash expired,
                        // or have left the RPC's recent status cache.
                        let status = self.swqos_status(&query.signature, true).await?;
                        if let Status::Unknown { slot } = &status {
                            if proves_expiry(valid_at, finalized_at, *slot) {
                                return Ok(Landing::BlockhashExpired);
                            }
                        }
                        if let Some(landing) = settle(status, options.commitment, &mut seen_in_slot)
                        {
                            return Ok(landing);
                        }
                    }
                }
            }
            let next = tokio::time::Instant::now() + options.poll_interval;
            if next >= deadline {
                return Ok(Landing::TimedOut { seen_in_slot });
            }
            tokio::time::sleep_until(next).await;
        }
    }

    /// The status of `signature`, searching transaction history when
    /// `history` is set.
    async fn swqos_status(&self, signature: &str, history: bool) -> Result<Status, ConfirmError> {
        const METHOD: &str = "getSignatureStatuses";
        let unexpected = || ConfirmError::UnexpectedResponse { method: METHOD };
        let result = self
            .rpc
            .get_signature_statuses(json!([[signature], {"searchTransactionHistory": history}]))?
            .send()
            .await?;
        let status = result
            .get("value")
            .and_then(Value::as_array)
            .and_then(|values| values.first())
            .ok_or_else(unexpected)?;
        if status.is_null() {
            let slot = result
                .get("context")
                .and_then(|context| context.get("slot"))
                .and_then(Value::as_u64)
                .ok_or_else(unexpected)?;
            return Ok(Status::Unknown { slot });
        }
        let slot = status
            .get("slot")
            .and_then(Value::as_u64)
            .ok_or_else(unexpected)?;
        let commitment = status
            .get("confirmationStatus")
            .and_then(Value::as_str)
            .and_then(SwqosCommitment::parse)
            .ok_or_else(unexpected)?;
        let error = status.get("err").filter(|error| !error.is_null()).cloned();
        Ok(Status::Seen {
            slot,
            commitment,
            error,
        })
    }

    /// Whether `blockhash` is valid in the bank at `commitment`, and the slot
    /// of that bank.
    async fn swqos_blockhash_valid(
        &self,
        blockhash: &str,
        commitment: SwqosCommitment,
    ) -> Result<(bool, u64), ConfirmError> {
        let result = self
            .rpc
            .is_blockhash_valid(json!([blockhash, {"commitment": commitment.as_str()}]))?
            .send()
            .await?;
        Ok((result.value, result.context.slot))
    }
}
