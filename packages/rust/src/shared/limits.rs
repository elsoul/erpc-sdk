//! The time limit and the cancellation of one call.

use std::{future::Future, pin::Pin, time::Duration};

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
/// call that is cancelled already does not start, and needs no runtime.
///
/// The caller pins the call, because a future that an `async fn` takes by value is
/// in its state twice.
pub(crate) async fn limited<T>(
    limit: Duration,
    cancellation: Option<&CancellationToken>,
    operation: Pin<&mut impl Future<Output = T>>,
) -> Result<T, Interrupted> {
    if cancellation.is_some_and(CancellationToken::is_cancelled) {
        return Err(Interrupted::Aborted);
    }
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

#[cfg(test)]
mod tests {
    use std::pin::pin;

    use futures_util::FutureExt;

    use super::*;

    #[test]
    fn a_call_that_is_cancelled_already_does_not_start() {
        let cancellation = CancellationToken::new();
        cancellation.cancel();
        let operation = pin!(async { panic!("the call started") });
        // There is no runtime here, and the time limit would need one.
        let result = limited(Duration::from_secs(1), Some(&cancellation), operation).now_or_never();
        assert!(matches!(result, Some(Err(Interrupted::Aborted))));
    }
}
