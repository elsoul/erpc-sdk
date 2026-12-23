//! Sending one transaction, and what was handed to QUIC.

use std::{fmt, time::SystemTime};

use bytes::Bytes;
use quinn::{StoppedError, VarInt, WriteError};

use super::Swqos;
use crate::swqos::{
    SwqosRegion,
    check::{CheckedTransaction, check_transaction},
    error::{SendError, SwqosError, peer_text},
};

impl Swqos {
    /// Checks `transaction` and writes it to one stream on the first open
    /// connection, in configured order. Closed connections are re-opened
    /// first, in that order and within the identity's connection budget,
    /// only when none is open. A send that waited for another send's re-open
    /// gets that re-open's error instead of re-opening again, and a region
    /// whose re-open failed, or was cut short because its send was dropped,
    /// is not tried again for one second. A refusal by the connection budget
    /// is not remembered.
    ///
    /// Returns once the bytes are handed to QUIC; use
    /// [`SendReceipt::acknowledged`] to wait until whoever answered the
    /// connection has acknowledged them, and the Solana client's
    /// `swqos_confirm` to read whether it landed.
    /// A failed send is never retried automatically.
    pub async fn send(&self, transaction: impl Into<Bytes>) -> Result<SendReceipt, SwqosError> {
        let bytes = transaction.into();
        let checked = check_transaction(&bytes)?;
        let (region, connection) = self.inner.usable_connection().await?;
        let deadline = tokio::time::Instant::now() + self.inner.send_timeout;
        let timeout = || SendError::Timeout {
            region,
            after: self.inner.send_timeout,
        };
        let lost = |error: &dyn fmt::Display| SendError::ConnectionLost {
            region,
            handed_off: false,
            detail: peer_text(&error.to_string()),
        };
        let mut stream = tokio::time::timeout_at(deadline, connection.open_uni())
            .await
            .map_err(|_| timeout())?
            .map_err(|error| lost(&error))?;
        tokio::time::timeout_at(deadline, stream.write_chunk(bytes))
            .await
            .map_err(|_| timeout())?
            .map_err(|error| write_failure(region, &error))?;
        stream.finish().map_err(|error| lost(&error))?;
        Ok(SendReceipt {
            transaction: checked,
            region,
            handed_off_at: SystemTime::now(),
            stream,
        })
    }
}

/// What [`Swqos::send`] handed to QUIC.
pub struct SendReceipt {
    transaction: CheckedTransaction,
    region: SwqosRegion,
    handed_off_at: SystemTime,
    stream: quinn::SendStream,
}

impl fmt::Debug for SendReceipt {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("SendReceipt")
            .field("signature", &self.signature())
            .field("region", &self.region)
            .field("size", &self.size())
            .field("handed_off_at", &self.handed_off_at)
            .finish_non_exhaustive()
    }
}

impl SendReceipt {
    /// The first signature (the transaction id) in base58.
    #[must_use]
    pub fn signature(&self) -> String {
        self.transaction.signature()
    }

    /// The region the stream was written to.
    #[must_use]
    pub const fn region(&self) -> SwqosRegion {
        self.region
    }

    /// Bytes written.
    #[must_use]
    pub const fn size(&self) -> usize {
        self.transaction.size()
    }

    /// When the bytes were handed to QUIC.
    #[must_use]
    pub const fn handed_off_at(&self) -> SystemTime {
        self.handed_off_at
    }

    /// What the pre-send check read.
    #[must_use]
    pub const fn transaction(&self) -> &CheckedTransaction {
        &self.transaction
    }

    /// Waits until the QUIC stack of whoever answered the connection has
    /// acknowledged every byte. It does not show that the provider's entry
    /// received or forwarded the transaction, or that the transaction landed.
    /// This costs about one round trip plus the peer's ACK delay.
    pub async fn acknowledged(&self) -> Result<(), SwqosError> {
        stopped_outcome(self.region, self.stream.stopped().await).map_err(Into::into)
    }
}

/// A failed stream write as the send error `send` returns.
pub(super) fn write_failure(region: SwqosRegion, error: &WriteError) -> SendError {
    match error {
        WriteError::Stopped(code) => SendError::StreamStopped {
            region,
            code: code.into_inner(),
        },
        other => SendError::ConnectionLost {
            region,
            handed_off: false,
            detail: peer_text(&other.to_string()),
        },
    }
}

/// What `quinn::SendStream::stopped` returned, as `acknowledged` reports it.
pub(super) fn stopped_outcome(
    region: SwqosRegion,
    stopped: Result<Option<VarInt>, StoppedError>,
) -> Result<(), SendError> {
    match stopped {
        Ok(None) => Ok(()),
        Ok(Some(code)) => Err(SendError::StreamStopped {
            region,
            code: code.into_inner(),
        }),
        Err(error) => Err(SendError::ConnectionLost {
            region,
            handed_off: true,
            detail: peer_text(&match error {
                StoppedError::ConnectionLost(error) => error.to_string(),
                other @ StoppedError::ZeroRttRejected => other.to_string(),
            }),
        }),
    }
}
