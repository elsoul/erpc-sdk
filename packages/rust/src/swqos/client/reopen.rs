//! Choosing an open connection, and re-opening closed ones.

use std::{
    sync::PoisonError,
    time::{Duration, Instant},
};

use super::{Inner, Slot};
use crate::swqos::{SwqosRegion, error::ConnectError};

/// How long a failed re-open of a region is remembered: re-opens in that
/// time skip the region and keep its error instead of spending the
/// connection budget on it again.
const REOPEN_FAILURE_MEMORY: Duration = Duration::from_secs(1);

/// The latest finished re-open of the closed connections.
#[derive(Default)]
pub(super) struct LastReopen {
    /// Re-opens finished so far.
    pub(super) finished: u64,
    /// The error it returned; `None` when it opened a connection or the
    /// connection budget refused it.
    failure: Option<ConnectError>,
}

impl LastReopen {
    /// Counts a finished re-open and keeps the error it returned, unless the
    /// connection budget refused it.
    pub(super) fn record(&mut self, error: Option<&ConnectError>) {
        self.finished += 1;
        self.failure = error
            .filter(|error| !matches!(error, ConnectError::ConnectBudgetExhausted { .. }))
            .cloned();
    }

    /// The error a send that saw `seen` re-opens finished gets instead of
    /// re-opening: the kept error of a re-open that finished since.
    pub(super) fn failure_since(&self, seen: u64) -> Option<ConnectError> {
        self.failure.clone().filter(|_| self.finished != seen)
    }
}

/// A re-open of one region in progress. Dropped before
/// [`ReopenAttempt::finish`], as when the send that runs it is dropped, it
/// keeps [`ConnectError::ReopenCancelled`] as the region's failure, so the
/// connection budget the attempt spent is not spent on the region again
/// within [`REOPEN_FAILURE_MEMORY`].
struct ReopenAttempt<'a> {
    slot: &'a Slot,
    finished: bool,
}

impl<'a> ReopenAttempt<'a> {
    const fn start(slot: &'a Slot) -> Self {
        Self {
            slot,
            finished: false,
        }
    }

    fn finish(mut self) {
        self.finished = true;
    }
}

impl Drop for ReopenAttempt<'_> {
    fn drop(&mut self) {
        if !self.finished {
            let cancelled = ConnectError::ReopenCancelled {
                region: self.slot.target.region,
            };
            *self
                .slot
                .reopen_failure
                .lock()
                .unwrap_or_else(PoisonError::into_inner) = Some((Instant::now(), cancelled));
        }
    }
}

impl Inner {
    /// The first open connection in send order. Only when none is open are
    /// the closed ones re-opened. A send that waited while another re-open
    /// finished and failed returns its error without re-opening.
    pub(super) async fn usable_connection(
        &self,
    ) -> Result<(SwqosRegion, quinn::Connection), ConnectError> {
        let seen = self.last_reopen().finished;
        if let Some(open) = self.first_open() {
            return Ok(open);
        }
        let _reopening = self.reopen.lock().await;
        if let Some(open) = self.first_open() {
            return Ok(open);
        }
        let waited_for = self.last_reopen().failure_since(seen);
        if let Some(error) = waited_for {
            return Err(error);
        }
        let reopened = self.reopen_closed().await;
        self.last_reopen().record(reopened.as_ref().err());
        reopened
    }

    fn last_reopen(&self) -> std::sync::MutexGuard<'_, LastReopen> {
        self.last_reopen
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Re-opens the closed connections in send order, within the connection
    /// budget, until one opens. A region whose re-open failed within
    /// [`REOPEN_FAILURE_MEMORY`] is skipped and its error kept; a refusal by
    /// the connection budget is not kept, and a re-open dropped before it
    /// finishes is kept as [`ConnectError::ReopenCancelled`].
    async fn reopen_closed(&self) -> Result<(SwqosRegion, quinn::Connection), ConnectError> {
        let mut first_error = None;
        for slot in &self.slots {
            if let Some(error) = slot.recent_reopen_failure() {
                first_error.get_or_insert(error);
                continue;
            }
            let attempt = ReopenAttempt::start(slot);
            let reopened = self.connect_one(&slot.target).await;
            attempt.finish();
            let mut failure = slot
                .reopen_failure
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            match reopened {
                Ok(live) => {
                    *failure = None;
                    let connection = live.connection.clone();
                    *slot.live.lock().unwrap_or_else(PoisonError::into_inner) = Some(live);
                    return Ok((slot.target.region, connection));
                }
                Err(error) => {
                    if !matches!(error, ConnectError::ConnectBudgetExhausted { .. }) {
                        *failure = Some((Instant::now(), error.clone()));
                    }
                    first_error.get_or_insert(error);
                }
            }
        }
        Err(first_error.unwrap_or(ConnectError::ConnectBudgetExhausted {
            retry_after: Duration::ZERO,
        }))
    }

    fn first_open(&self) -> Option<(SwqosRegion, quinn::Connection)> {
        self.slots.iter().find_map(|slot| {
            slot.open_connection()
                .map(|connection| (slot.target.region, connection))
        })
    }
}

impl Slot {
    fn recent_reopen_failure(&self) -> Option<ConnectError> {
        self.reopen_failure
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .filter(|(failed_at, _)| failed_at.elapsed() < REOPEN_FAILURE_MEMORY)
            .map(|(_, error)| error.clone())
    }

    fn open_connection(&self) -> Option<quinn::Connection> {
        let live = self.live.lock().unwrap_or_else(PoisonError::into_inner);
        live.as_ref()
            .filter(|live| live.connection.close_reason().is_none())
            .map(|live| live.connection.clone())
    }
}
