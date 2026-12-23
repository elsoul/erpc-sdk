//! Errors of the builder and the identity.

use std::io;

use crate::swqos::SwqosRegion;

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
