//! The notifications of one subscription, on their way from the connection to the program.

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use serde_json::Value;
use tokio::{sync::Notify, task::coop::consume_budget};

use crate::{
    ErpcError, Result,
    error::{MISSED, invalid_response},
};

/// How many notifications a subscription keeps for its program.
pub(super) const CAPACITY: usize = 256;

/// The `result` of a notification, or `None` when it has none.
pub(super) type Notification = Arc<Option<Value>>;

/// The last notifications that were not read.
#[derive(Default)]
pub(super) struct Unread {
    pub(super) waiting: VecDeque<Notification>,
    /// How many older ones were dropped.
    pub(super) missed: usize,
}

impl Unread {
    fn push(&mut self, notification: Notification) {
        if self.waiting.len() == CAPACITY {
            self.waiting.pop_front();
            self.missed += 1;
        }
        self.waiting.push_back(notification);
    }
}

/// How a subscription has ended.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum End {
    /// The program ended it, or its last notification has arrived.
    Finished,
    /// The connection was lost.
    Lost,
}

pub(super) struct Inbox {
    /// The method that ends the subscription on the server.
    pub(super) unsubscribe_method: String,
    state: Mutex<State>,
    changed: Notify,
    /// Tells whether the server ends the subscription with this notification.
    is_last: fn(&Value) -> bool,
}

#[derive(Default)]
struct State {
    unread: Unread,
    /// The program has asked for the end.
    is_leaving: bool,
    end: Option<End>,
}

impl Inbox {
    pub(super) fn new(is_last: fn(&Value) -> bool, unsubscribe_method: &str) -> Arc<Self> {
        Arc::new(Self {
            unsubscribe_method: unsubscribe_method.to_owned(),
            state: Mutex::default(),
            changed: Notify::new(),
            is_last,
        })
    }

    /// Adds what has arrived before the program knew the subscription. Returns whether the
    /// subscription goes on after it.
    pub(super) fn begin(&self, early: Unread) -> bool {
        self.lock().unread.missed = early.missed;
        let mut early = early.waiting.into_iter();
        early.all(|notification| self.put(notification))
    }

    /// Adds a notification, and returns whether the subscription goes on after it. One that
    /// has ended receives nothing more.
    pub(super) fn put(&self, notification: Notification) -> bool {
        let is_last = notification.as_ref().as_ref().is_some_and(self.is_last);
        let mut state = self.lock();
        if state.end.is_some() {
            return false;
        }
        state.unread.push(notification);
        if is_last {
            state.end = Some(End::Finished);
        }
        drop(state);
        self.changed.notify_waiters();
        !is_last
    }

    /// Ends the subscription after what has arrived. A second end changes nothing.
    pub(super) fn end(&self, end: End) {
        self.lock().end.get_or_insert(end);
        self.changed.notify_waiters();
    }

    /// The program asks for the end, which the server may answer later.
    pub(super) fn leave(&self) {
        self.lock().is_leaving = true;
    }

    /// The server has not ended the subscription, so it still has to hear of a drop.
    pub(super) fn stay(&self) {
        self.lock().is_leaving = false;
    }

    /// The program does not have the subscription any more. Returns whether the server still
    /// has to hear of it.
    pub(super) fn give_up(&self) -> bool {
        let mut state = self.lock();
        state.end.replace(End::Finished).is_none() && !state.is_leaving
    }

    /// The server has ended the subscription, maybe because of an equal one.
    pub(super) fn stop(&self) {
        let is_leaving = self.lock().is_leaving;
        self.end(if is_leaving { End::Finished } else { End::Lost });
    }

    pub(super) fn ended(&self) -> Option<End> {
        self.lock().end
    }

    /// Waits for the next notification, or for the end, which is `None`.
    pub(super) async fn take(&self) -> Result<Option<Value>> {
        // A program that is always behind still lets the other tasks of its thread run.
        consume_budget().await;
        loop {
            // This also hears of a change that comes before it is awaited.
            let changed = self.changed.notified();
            if let Some(result) = self.take_now() {
                return result;
            }
            changed.await;
        }
    }

    fn take_now(&self) -> Option<Result<Option<Value>>> {
        let mut state = self.lock();
        let missed = std::mem::take(&mut state.unread.missed);
        if missed > 0 {
            return Some(Err(ErpcError::Transport(format!(
                "{MISSED}{missed} of its notifications"
            ))));
        }
        if let Some(notification) = state.unread.waiting.pop_front() {
            let result = Arc::unwrap_or_clone(notification)
                .ok_or_else(|| invalid_response("ERPC returned an invalid notification"));
            return Some(result.map(Some));
        }
        state.end.map(|end| match end {
            End::Finished => Ok(None),
            End::Lost => Err(stream_closed()),
        })
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

pub(super) fn stream_closed() -> ErpcError {
    ErpcError::Transport("ERPC WebSocket notification stream closed".to_owned())
}
