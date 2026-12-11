//! Errors, one type per stage: configuration, check, connect, send, confirm.
//!
//! Every variant names the next thing to do (`next_step`), and none of them
//! carries the identity's secret key, or the file path or variable name an
//! identity was read from.

use std::{io, time::Duration};

use super::{SwqosRegion, check::TransactionFormat};

/// The most characters of entry-supplied text an error carries.
const PEER_TEXT_MAX_CHARS: usize = 256;

/// Entry-supplied text as an error carries it: every character outside
/// printable ASCII (U+0020 to U+007E) escaped, cut to at most 256 characters
/// (then `...`).
pub(crate) fn peer_text(text: &str) -> String {
    let mut out = String::new();
    let mut count = 0;
    for character in text.chars() {
        let escape = !matches!(character, ' '..='~');
        let width = if escape {
            character.escape_default().count()
        } else {
            1
        };
        if count + width > PEER_TEXT_MAX_CHARS {
            out.push_str("...");
            break;
        }
        if escape {
            out.extend(character.escape_default());
        } else {
            out.push(character);
        }
        count += width;
    }
    out
}

/// Any SWQoS Premium error, by stage.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum SwqosError {
    /// The builder or identity configuration is invalid.
    #[error("{0}. {next}", next = .0.next_step())]
    Config(#[from] ConfigError),
    /// The transaction failed the pre-send check; nothing was sent.
    #[error("{0}. {next}", next = .0.next_step())]
    Check(#[from] CheckError),
    /// No connection could be established or kept.
    #[error("{0}. {next}{detail}", next = .0.next_step(), detail = entry_detail(.0))]
    Connect(#[from] ConnectError),
    /// The transaction could not be handed to QUIC, or the peer refused it.
    #[error("{0}. {next}", next = .0.next_step())]
    Send(#[from] SendError),
    /// The landing status could not be read.
    #[error("{0}. {next}", next = .0.next_step())]
    Confirm(#[from] ConfirmError),
}

/// What the entry said, as the last part of a connect error's message: the
/// text for [`ConnectError::NotAllowlisted`], and nothing for the others
/// (their messages already carry theirs).
pub(super) fn entry_detail(error: &ConnectError) -> String {
    match error {
        ConnectError::NotAllowlisted { reason, .. } => {
            format!(" Detail from the entry: {reason}")
        }
        _ => String::new(),
    }
}

/// A connect error's message with the entry's own text kept: for
/// [`ConnectError::NotAllowlisted`] the sentence, a full stop, then the
/// detail; for the others the message unchanged.
pub(super) fn message_with_detail(error: &ConnectError) -> String {
    let detail = entry_detail(error);
    if detail.is_empty() {
        error.to_string()
    } else {
        format!("{error}.{detail}")
    }
}

impl SwqosError {
    /// One sentence on what to do next.
    #[must_use]
    pub fn next_step(&self) -> &'static str {
        match self {
            Self::Config(error) => error.next_step(),
            Self::Check(error) => error.next_step(),
            Self::Connect(error) => error.next_step(),
            Self::Send(error) => error.next_step(),
            Self::Confirm(error) => error.next_step(),
        }
    }
}

/// Configuration errors.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum ConfigError {
    /// The identity environment variable is not set.
    #[error("the identity environment variable passed to from_env is not set")]
    IdentityEnvMissing,
    /// The identity is not a 64-number Solana keypair.
    #[error("the identity from {origin} is not a Solana keypair: {problem}")]
    IdentityFormat {
        /// Where the identity came from, as a fixed description (never its
        /// value, file path, or variable name).
        origin: String,
        /// What is wrong with its shape.
        problem: String,
    },
    /// The public half of the keypair does not match its seed.
    #[error("the identity from {origin} has a public key that does not match its seed")]
    IdentityMismatch {
        /// Where the identity came from, as a fixed description (never its
        /// value, file path, or variable name).
        origin: String,
    },
    /// The identity file could not be read.
    #[error("the identity file passed to from_file could not be read ({kind})")]
    IdentityFile {
        /// I/O error kind.
        kind: io::ErrorKind,
    },
    /// `connect` was called without an identity.
    #[error("no identity was configured")]
    MissingIdentity,
    /// No region was selected.
    #[error("no region was selected")]
    NoRegions,
    /// A region was listed twice.
    #[error("region {region:?} is listed more than once")]
    DuplicateRegion {
        /// The repeated region.
        region: SwqosRegion,
    },
    /// `nearest(0)` or more regions than there are candidates.
    #[error("nearest({requested}) needs between 1 and {available} candidate regions")]
    InvalidNearest {
        /// Requested count.
        requested: usize,
        /// Candidate regions.
        available: usize,
    },
    /// The data address of a region could not be parsed.
    #[error("the address {address} for region {region:?} is not a socket address")]
    InvalidAddress {
        /// Region.
        region: SwqosRegion,
        /// The address text.
        address: String,
    },
    /// The QUIC or TLS configuration could not be built.
    #[error("the QUIC client could not be configured: {detail}")]
    Transport {
        /// Library message.
        detail: String,
    },
}

impl ConfigError {
    /// One sentence on what to do next.
    #[must_use]
    pub const fn next_step(&self) -> &'static str {
        match self {
            Self::IdentityEnvMissing => {
                "Set the environment variable whose name you passed to `identity_from_env` (the README uses `ERPC_SWQOS_IDENTITY`) to the identity keypair JSON (64 numbers), or pass the identity with `identity(...)`."
            }
            Self::IdentityFormat { .. } => {
                "Provide the identity as a Solana keypair JSON array of 64 numbers (seed then public key)."
            }
            Self::IdentityMismatch { .. } => {
                "Use the keypair file exactly as `solana-keygen` wrote it; the last 32 numbers must be the public key of the first 32."
            }
            Self::IdentityFile { .. } => "Check the path and its read permission.",
            Self::MissingIdentity => {
                "Call `identity(...)`, `identity_from_file(...)`, or `identity_from_env(...)` before `connect`."
            }
            Self::NoRegions => {
                "Name regions with `regions([...])` or let the SDK pick with `nearest(n)`."
            }
            Self::DuplicateRegion { .. } => "List each region once.",
            Self::InvalidNearest { .. } => {
                "Pass a count between 1 and the number of candidate regions."
            }
            Self::InvalidAddress { .. } => {
                "Pass the entry address with `endpoint(region, address)`."
            }
            Self::Transport { .. } => "Report this as an SDK bug with the message.",
        }
    }
}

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

/// Connection errors.
#[derive(Clone, Debug, thiserror::Error)]
#[non_exhaustive]
pub enum ConnectError {
    /// The entry closed the connection because the identity is not registered.
    ///
    /// The entry's own text is in `reason`; it also ends the message of the
    /// [`SwqosError`] that wraps this error, after the next step.
    #[error(
        "region {region:?} rejected identity {identity}: this public key is not registered for SWQoS Premium in that region"
    )]
    NotAllowlisted {
        /// Region.
        region: SwqosRegion,
        /// Identity public key.
        identity: String,
        /// Reason text from the entry, as the entry sent it (escaped and
        /// bounded).
        reason: String,
    },
    /// The entry closed the connection for another reason.
    #[error("region {region:?} closed the connection (code {code:#x}): {reason}")]
    Rejected {
        /// Region.
        region: SwqosRegion,
        /// QUIC error code (`0x100 + alert` for TLS alerts).
        code: u64,
        /// Reason text from the entry.
        reason: String,
    },
    /// The entry does not speak the expected application protocol.
    #[error("region {region:?} does not accept the application protocol")]
    AlpnMismatch {
        /// Region.
        region: SwqosRegion,
    },
    /// The entry did not confirm the handshake in time.
    #[error("region {region:?} did not confirm the handshake within {after:?}")]
    Timeout {
        /// Region.
        region: SwqosRegion,
        /// Time waited.
        after: Duration,
    },
    /// The entry could not be reached.
    #[error("region {region:?} could not be reached: {detail}")]
    Unreachable {
        /// Region.
        region: SwqosRegion,
        /// Library message.
        detail: String,
    },
    /// The per-identity connection budget is used up.
    #[error("the connection budget for this identity is used up; retry after {retry_after:?}")]
    ConnectBudgetExhausted {
        /// Time until the oldest counted connection leaves the window.
        retry_after: Duration,
    },
    /// This client's TLS checks refused the entry: its handshake signature
    /// does not match the certificate it presented, or the certificate could
    /// not be read.
    #[error("region {region:?} failed this client's TLS checks: {reason}")]
    ServerAuthenticationFailed {
        /// Region.
        region: SwqosRegion,
        /// The TLS error.
        reason: String,
    },
    /// A re-open of the region was dropped before its handshake finished,
    /// as when the send that ran it was dropped; it is not tried again for
    /// one second.
    #[error("the re-open of region {region:?} was dropped before its handshake finished")]
    ReopenCancelled {
        /// Region.
        region: SwqosRegion,
    },
}

impl ConnectError {
    /// One sentence on what to do next.
    #[must_use]
    pub const fn next_step(&self) -> &'static str {
        match self {
            Self::NotAllowlisted { .. } => {
                "Register this identity's public key for the region at https://dashboard.erpc.global/en/user/swqos; registration takes about 30 seconds to reach the entries."
            }
            Self::Rejected { .. } => {
                "Read the reason; if it persists, try another region and report the code."
            }
            Self::AlpnMismatch { .. } => {
                "Check that the address is an SWQoS Premium QUIC entry, not another service."
            }
            Self::Timeout { .. } | Self::Unreachable { .. } => {
                "Check UDP egress to the entry, then try again or pick another region."
            }
            Self::ConnectBudgetExhausted { .. } => {
                "Wait for `retry_after`; other processes using the same identity count against the same limit."
            }
            Self::ServerAuthenticationFailed { .. } => {
                "Do not send through this address: whoever answered could not prove it holds the key it presented. Check the address and the network path."
            }
            Self::ReopenCancelled { .. } => {
                "Let a send run for at least the connect timeout; the region is tried again one second after the dropped re-open."
            }
        }
    }
}

/// Send errors.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum SendError {
    /// The connection was lost. `handed_off` tells whether every byte had been
    /// handed to QUIC before it was lost.
    #[error("the connection to region {region:?} was lost ({detail})")]
    ConnectionLost {
        /// Region.
        region: SwqosRegion,
        /// Whether every byte was handed to QUIC first.
        handed_off: bool,
        /// Library message.
        detail: String,
    },
    /// The entry stopped the stream.
    #[error("region {region:?} stopped the stream with code {code}")]
    StreamStopped {
        /// Region.
        region: SwqosRegion,
        /// Stop code.
        code: u64,
    },
    /// No stream could be opened in time (the entry's concurrent stream
    /// limit was full).
    #[error("region {region:?} had no free stream within {after:?}")]
    Timeout {
        /// Region.
        region: SwqosRegion,
        /// Time waited.
        after: Duration,
    },
}

impl SendError {
    /// One sentence on what to do next.
    #[must_use]
    pub const fn next_step(&self) -> &'static str {
        match self {
            Self::ConnectionLost {
                handed_off: false, ..
            }
            | Self::Timeout { .. } => {
                "Nothing was handed off; sending the same bytes again is safe (the signature lands at most once)."
            }
            Self::ConnectionLost {
                handed_off: true, ..
            }
            | Self::StreamStopped { .. } => {
                "The bytes may have arrived; read the landing status before sending them again."
            }
        }
    }
}

/// Landing-status errors.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum ConfirmError {
    /// The RPC request failed.
    #[error("the landing status could not be read: {0}")]
    Rpc(#[from] crate::ErpcError),
    /// The RPC returned a shape the SDK does not understand.
    #[error("the RPC returned an unexpected {method} result")]
    UnexpectedResponse {
        /// RPC method.
        method: &'static str,
    },
}

impl ConfirmError {
    /// One sentence on what to do next.
    #[must_use]
    pub const fn next_step(&self) -> &'static str {
        match self {
            Self::Rpc(_) => "Check the RPC endpoint and API key, then read the status again.",
            Self::UnexpectedResponse { .. } => {
                "Check that the endpoint is a Solana JSON-RPC endpoint."
            }
        }
    }
}

#[cfg(test)]
mod message_with_detail_tests {
    use super::{ConnectError, SwqosRegion, message_with_detail};

    #[test]
    fn a_refusal_keeps_the_entrys_own_text_after_the_sdk_sentence() {
        let refusal = ConnectError::NotAllowlisted {
            region: SwqosRegion::London,
            identity: "identity".to_owned(),
            reason: "text from the entry".to_owned(),
        };
        let message = message_with_detail(&refusal);
        let sentence = refusal.to_string();
        assert!(message.starts_with(&sentence), "{message}");
        assert!(
            message.ends_with("Detail from the entry: text from the entry"),
            "{message}"
        );

        let other = ConnectError::AlpnMismatch {
            region: SwqosRegion::London,
        };
        assert_eq!(message_with_detail(&other), other.to_string());
    }
}
