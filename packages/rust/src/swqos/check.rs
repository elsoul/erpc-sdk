//! The pre-send transaction check.
//!
//! SWQoS Premium entries do not simulate transactions and drop malformed ones
//! without a reply, so the SDK refuses anything outside a closed table of wire
//! formats before it is written to a stream:
//!
//! | Format | Recognised by | Size limit |
//! |---|---|---|
//! | legacy | compact signature count, then a message whose first byte has the top bit clear | 1232 bytes |
//! | v0 | compact signature count, then the message version byte `0x80` | 1232 bytes |
//! | v1 (SIMD-0385) | leading version byte `0x81`; signatures are a fixed-length tail | 4096 bytes |
//!
//! Every transaction must also fit one entry stream. Signatures are counted
//! against the message header and must not be all zero; they are not verified
//! cryptographically.

mod parse;

use std::fmt;

use self::parse::{parse_signature_first, parse_v1};
use super::error::CheckError;

const SIGNATURE_BYTES: usize = 64;
const PACKET_DATA_SIZE: usize = 1232;
const V1_MAX_TRANSACTION_SIZE: usize = 4096;
const MESSAGE_VERSION_PREFIX: u8 = 0x80;
const V1_PREFIX: u8 = MESSAGE_VERSION_PREFIX | 1;

/// A Solana transaction wire format accepted by the pre-send check.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum TransactionFormat {
    /// Legacy transaction.
    Legacy,
    /// Version 0 transaction (address lookup tables).
    V0,
    /// Version 1 transaction (SIMD-0385).
    V1,
}

impl TransactionFormat {
    /// The lowercase name used in the shared check vectors.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Legacy => "legacy",
            Self::V0 => "v0",
            Self::V1 => "v1",
        }
    }

    /// The largest serialized transaction this format allows.
    #[must_use]
    pub const fn max_size(self) -> usize {
        match self {
            Self::Legacy | Self::V0 => PACKET_DATA_SIZE,
            Self::V1 => V1_MAX_TRANSACTION_SIZE,
        }
    }
}

impl fmt::Display for TransactionFormat {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// What the pre-send check read from an accepted transaction.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CheckedTransaction {
    format: TransactionFormat,
    size: usize,
    signature_count: usize,
    first_signature: [u8; SIGNATURE_BYTES],
    recent_blockhash: [u8; 32],
    uses_durable_nonce: bool,
}

impl CheckedTransaction {
    /// The wire format.
    #[must_use]
    pub const fn format(&self) -> TransactionFormat {
        self.format
    }

    /// Serialized size in bytes.
    #[must_use]
    pub const fn size(&self) -> usize {
        self.size
    }

    /// Number of signatures.
    #[must_use]
    pub const fn signature_count(&self) -> usize {
        self.signature_count
    }

    /// The first signature (the transaction id) in base58.
    #[must_use]
    pub fn signature(&self) -> String {
        crate::shared::encoding::encode_base58(&self.first_signature)
    }

    /// The recent blockhash (lifetime specifier) in base58. For a
    /// durable-nonce transaction this is the nonce value.
    #[must_use]
    pub fn recent_blockhash(&self) -> String {
        crate::shared::encoding::encode_base58(&self.recent_blockhash)
    }

    /// Whether the first instruction is the System Program's
    /// `AdvanceNonceAccount`, so the transaction's lifetime comes from a
    /// nonce account rather than its blockhash.
    #[must_use]
    pub const fn uses_durable_nonce(&self) -> bool {
        self.uses_durable_nonce
    }
}

/// Checks a signed transaction against the closed format table before it is
/// sent. Returns what was read, or the first problem found.
pub fn check_transaction(bytes: &[u8]) -> Result<CheckedTransaction, CheckError> {
    let entry_limit = crate::generated::swqos::MAX_STREAM_BYTES;
    let Some(&first) = bytes.first() else {
        return Err(CheckError::Truncated { format: None });
    };
    if bytes.len() > entry_limit {
        return Err(CheckError::TooLarge {
            format: None,
            size: bytes.len(),
            limit: entry_limit,
        });
    }
    let checked = if first & MESSAGE_VERSION_PREFIX == 0 {
        parse_signature_first(bytes)?
    } else if first == V1_PREFIX {
        parse_v1(bytes)?
    } else {
        return Err(CheckError::UnsupportedFormat { first_byte: first });
    };
    let limit = checked.format.max_size().min(entry_limit);
    if checked.size > limit {
        return Err(CheckError::TooLarge {
            format: Some(checked.format),
            size: checked.size,
            limit,
        });
    }
    Ok(checked)
}
