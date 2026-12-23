//! Errors of the pre-send check.

use crate::swqos::check::TransactionFormat;

/// Pre-send check errors. Nothing was sent.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[non_exhaustive]
pub enum CheckError {
    /// The bytes end before the transaction does.
    #[error("the transaction bytes end early{}", format_suffix(*format))]
    Truncated {
        /// Format, once known.
        format: Option<TransactionFormat>,
    },
    /// Bytes follow the end of the transaction.
    #[error("{extra} bytes follow the end of the transaction{}", format_suffix(*format))]
    TrailingBytes {
        /// Format, once known.
        format: Option<TransactionFormat>,
        /// Extra byte count.
        extra: usize,
    },
    /// The transaction is larger than its format or the entry stream allows.
    #[error("the transaction is {size} bytes, {} over the {limit}-byte limit{}", size - limit, format_suffix(*format))]
    TooLarge {
        /// Format, when the format limit applied.
        format: Option<TransactionFormat>,
        /// Size in bytes.
        size: usize,
        /// Limit in bytes.
        limit: usize,
    },
    /// The number of signatures differs from what the message header requires.
    #[error("the message requires {required} signatures but {present} are present")]
    SignatureCountMismatch {
        /// Required by the header.
        required: usize,
        /// Present in the transaction.
        present: usize,
    },
    /// A signature is all zero (the transaction was not signed).
    #[error("signature {index} is all zero")]
    EmptySignature {
        /// Signature position.
        index: usize,
    },
    /// The version byte is outside the closed format table.
    #[error("version byte 0x{first_byte:02x} is not a supported transaction format")]
    UnsupportedFormat {
        /// The byte that selected the format.
        first_byte: u8,
    },
    /// The structure is invalid.
    #[error("the transaction is malformed: {reason}{}", format_suffix(*format))]
    Malformed {
        /// Format, once known.
        format: Option<TransactionFormat>,
        /// What is wrong.
        reason: &'static str,
    },
}

fn format_suffix(format: Option<TransactionFormat>) -> String {
    format.map_or_else(String::new, |format| format!(" ({format})"))
}

impl CheckError {
    /// The name used in the shared check vectors.
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::Truncated { .. } => "truncated",
            Self::TrailingBytes { .. } => "trailing_bytes",
            Self::TooLarge { .. } => "too_large",
            Self::SignatureCountMismatch { .. } => "signature_count_mismatch",
            Self::EmptySignature { .. } => "empty_signature",
            Self::UnsupportedFormat { .. } => "unsupported_format",
            Self::Malformed { .. } => "malformed",
        }
    }

    /// One sentence on what to do next.
    #[must_use]
    pub const fn next_step(&self) -> &'static str {
        match self {
            Self::Truncated { .. } | Self::TrailingBytes { .. } | Self::Malformed { .. } => {
                "Pass exactly the serialized signed transaction bytes (decode base64 or base58 first)."
            }
            Self::TooLarge { .. } => {
                "Shrink the transaction below the limit: fewer instructions or accounts, or a v0 lookup table."
            }
            Self::SignatureCountMismatch { .. } | Self::EmptySignature { .. } => {
                "Sign the transaction with every required signer before sending."
            }
            Self::UnsupportedFormat { .. } => "Serialize the transaction as legacy, v0, or v1.",
        }
    }
}
