//! Errors of opening a connection.

use std::time::Duration;

use crate::swqos::SwqosRegion;

#[cfg(doc)]
use super::SwqosError;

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
