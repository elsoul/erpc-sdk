//! What arrives while a subscription starts. The answer that names the subscription may come
//! later.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, VecDeque},
    sync::Arc,
};

use super::{
    SubscriptionId,
    inbox::{CAPACITY, Notification, Unread},
};

/// The calls that start a subscription, and what has arrived since.
#[derive(Default)]
pub(super) struct Early {
    calls: BTreeSet<u64>,
    /// The last one that was added to `calls`.
    newest: u64,
    arrived: HashMap<SubscriptionId, Arrived>,
    /// The newest call when `arrived` was cleaned up.
    last_cleanup: u64,
}

/// The last notifications with one identifier.
#[derive(Default)]
struct Arrived {
    /// Each with the newest call before it.
    waiting: VecDeque<(u64, Notification)>,
    /// How many older ones were dropped, for each of these calls.
    missed: BTreeMap<u64, usize>,
}

impl Early {
    /// Keeps what arrives from now on. A later call has a higher number.
    pub(super) fn add_call(&mut self, call: u64) {
        self.calls.insert(call);
        self.newest = call;
    }

    pub(super) fn push(&mut self, id: SubscriptionId, notification: Notification) {
        if !self.calls.is_empty() {
            let arrived = self.arrived.entry(id).or_default();
            arrived.push(self.newest, notification);
        }
    }

    /// What has arrived after this call with this identifier.
    pub(super) fn after(&self, call: u64, id: &SubscriptionId) -> Unread {
        let arrived = self.arrived.get(id).map(|arrived| arrived.after(call));
        arrived.unwrap_or_default()
    }

    /// Forgets this call, and drops what no other call needs.
    pub(super) fn end_call(&mut self, call: u64) {
        if !self.calls.remove(&call) {
            return;
        }
        match self.calls.first() {
            None => self.arrived = HashMap::new(),
            // This looks at every identifier. It does so again only when all the calls have
            // ended that were there the last time, so that many calls at once stay fast.
            Some(oldest) if *oldest > self.last_cleanup => {
                self.arrived
                    .retain(|_, arrived| arrived.forget_before(*oldest));
                self.last_cleanup = self.newest;
            }
            Some(_) => {}
        }
    }

    /// Whether no call starts a subscription. Then nothing is kept.
    pub(super) fn is_empty(&self) -> bool {
        self.calls.is_empty() && self.arrived.is_empty()
    }
}

impl Arrived {
    fn push(&mut self, newest: u64, notification: Notification) {
        if self.waiting.len() == CAPACITY {
            if let Some((call, _)) = self.waiting.pop_front() {
                *self.missed.entry(call).or_default() += 1;
            }
        }
        self.waiting.push_back((newest, notification));
    }

    fn after(&self, call: u64) -> Unread {
        let waiting = self.waiting.range(self.count_before(call)..);
        Unread {
            waiting: waiting.map(|(_, one)| Arc::clone(one)).collect(),
            missed: self.missed.range(call..).map(|(_, count)| count).sum(),
        }
    }

    /// Returns whether anything is left.
    fn forget_before(&mut self, call: u64) -> bool {
        self.waiting.drain(..self.count_before(call));
        self.missed = self.missed.split_off(&call);
        !self.waiting.is_empty()
    }

    fn count_before(&self, call: u64) -> usize {
        self.waiting.partition_point(|(newest, _)| *newest < call)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push(early: &mut Early, id: u64, count: usize) {
        for _ in 0..count {
            early.push(SubscriptionId::Number(id), Arc::new(None));
        }
    }

    /// On a busy connection, there may always be a call that starts a subscription.
    #[test]
    fn what_no_call_needs_is_dropped() {
        const SLOW: u64 = 1;
        const BUSY: u64 = 2;
        let mut early = Early::default();
        push(&mut early, SLOW, 1);
        assert!(early.is_empty());

        early.add_call(1);
        for call in 1..10 {
            push(&mut early, 10 + call, 1);
            push(&mut early, SLOW, 2);
            push(&mut early, BUSY, CAPACITY);
            early.add_call(call + 1);
            push(&mut early, SLOW, 1);
            push(&mut early, BUSY, CAPACITY + 1);

            early.end_call(call);
            assert_eq!(early.arrived.len(), 2);
            let arrived = |id| &early.arrived[&SubscriptionId::Number(id)];
            assert_eq!(arrived(SLOW).waiting.len(), 1);
            assert_eq!(arrived(BUSY).missed.len(), 1);
        }
        early.end_call(10);
        assert!(early.is_empty());
    }
}
