use std::time::Duration;

use quinn::{VarInt, WriteError};

use super::{
    reopen::LastReopen,
    send::{stopped_outcome, write_failure},
};
use crate::swqos::{
    SwqosRegion,
    error::{ConnectError, SendError},
};

#[test]
fn a_waiting_send_gets_a_failed_reopen_but_not_a_budget_refusal() {
    let mut last = LastReopen::default();
    let seen = last.finished;
    last.record(Some(&ConnectError::Timeout {
        region: SwqosRegion::Ny,
        after: Duration::from_secs(2),
    }));
    assert!(matches!(
        last.failure_since(seen),
        Some(ConnectError::Timeout {
            region: SwqosRegion::Ny,
            ..
        })
    ));
    // A send that started after that re-open finished re-opens itself.
    assert!(last.failure_since(last.finished).is_none());

    let seen = last.finished;
    last.record(Some(&ConnectError::ConnectBudgetExhausted {
        retry_after: Duration::from_secs(5),
    }));
    assert!(last.failure_since(seen).is_none());

    let seen = last.finished;
    last.record(Some(&ConnectError::Timeout {
        region: SwqosRegion::Ny,
        after: Duration::from_secs(2),
    }));
    let failed = last.finished;
    last.record(None);
    assert!(last.failure_since(seen).is_none());
    assert!(last.failure_since(failed).is_none());
}

#[test]
fn a_stop_from_the_entry_is_reported_as_stream_stopped_with_its_code() {
    let code = VarInt::from_u32(9);
    assert!(matches!(
        stopped_outcome(SwqosRegion::Ny, Ok(Some(code))),
        Err(SendError::StreamStopped {
            region: SwqosRegion::Ny,
            code: 9
        })
    ));
    assert!(matches!(
        write_failure(SwqosRegion::Ny, &WriteError::Stopped(code)),
        SendError::StreamStopped {
            region: SwqosRegion::Ny,
            code: 9
        }
    ));
    assert!(stopped_outcome(SwqosRegion::Ny, Ok(None)).is_ok());
    assert!(matches!(
        write_failure(SwqosRegion::Ny, &WriteError::ClosedStream),
        SendError::ConnectionLost {
            handed_off: false,
            ..
        }
    ));
}
