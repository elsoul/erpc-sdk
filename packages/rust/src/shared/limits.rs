//! The time limit and the cancellation of one call.

use std::{future::Future, time::Duration};

use tokio_util::sync::CancellationToken;

/// Why a call has no result of its own.
#[derive(Clone, Copy)]
pub(crate) enum Interrupted {
    /// The caller cancelled it.
    Aborted,
    /// It took longer than this limit.
    TimedOut(Duration),
}

/// Runs one call until it ends, its time is over, or the caller cancels it. A
/// call that is cancelled already does not start.
pub(crate) async fn limited<T>(
    limit: Duration,
    cancellation: Option<&CancellationToken>,
    operation: impl Future<Output = T>,
) -> Result<T, Interrupted> {
    let timed = tokio::time::timeout(limit, operation);
    let result = if let Some(cancellation) = cancellation {
        tokio::select! {
            biased;
            () = cancellation.cancelled() => return Err(Interrupted::Aborted),
            result = timed => result,
        }
    } else {
        timed.await
    };
    result.map_err(|_| Interrupted::TimedOut(limit))
}
