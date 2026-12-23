//! Errors of one send.

use std::time::Duration;

use crate::swqos::SwqosRegion;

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
