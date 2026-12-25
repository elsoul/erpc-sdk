//! Which call and which subscriptions a message of the server is for.

use std::{
    collections::HashMap,
    ptr,
    sync::{Arc, Weak},
};

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

use super::{
    SubscriptionId,
    closing::Why,
    early::Early,
    inbox::{End, Inbox, Notification},
};
use crate::Result;

/// What the answer to a call does to the subscriptions, before the next message is read.
pub(super) enum Effect {
    Nothing,
    /// The answer is the identifier of this subscription.
    Start(Arc<Inbox>),
    /// With the answer `true`, the server has ended what has this identifier.
    Stop(SubscriptionId),
}

struct Call {
    answer: oneshot::Sender<Result<Value>>,
    effect: Effect,
}

/// The calls and the subscriptions of one connection.
#[derive(Default)]
pub(super) struct Routes {
    calls: HashMap<u64, Call>,
    last_call: u64,
    /// A Solana node gives equal subscriptions of one connection the same identifier, and
    /// sends a notification once. Some of these may have ended.
    subscriptions: HashMap<SubscriptionId, Vec<Weak<Inbox>>>,
    /// What the program has, by the call that started it.
    started: HashMap<u64, (SubscriptionId, Arc<Inbox>)>,
    /// What the program has given up and the server may still have, with the method that ends it.
    given_up: HashMap<SubscriptionId, String>,
    early: Early,
    /// Why the server has closed the connection.
    pub(super) why: Why,
}

impl Routes {
    /// Expects an answer to a new call, and returns its number.
    pub(super) fn add_call(&mut self, effect: Effect) -> (u64, oneshot::Receiver<Result<Value>>) {
        self.last_call += 1;
        let call = self.last_call;
        if matches!(effect, Effect::Start(_)) {
            self.early.add_call(call);
        }
        let (answer, received) = oneshot::channel();
        self.calls.insert(call, Call { answer, effect });
        (call, received)
    }

    /// The program has given up this call, or the subscription that the call has started. The
    /// answer still counts when it ends a subscription, which would wait for ever, and when it
    /// starts one, which would never end.
    pub(super) fn give_up(&mut self, call: u64) {
        if let Some((id, inbox)) = self.started.remove(&call) {
            if inbox.give_up() {
                self.given_up.insert(id, inbox.unsubscribe_method.clone());
            }
        }
        let effect = self.calls.get(&call).map(|call| &call.effect);
        if matches!(effect, Some(Effect::Nothing)) {
            self.calls.remove(&call);
        }
        self.early.end_call(call);
    }

    /// Ends on the server what the program has given up. An equal subscription has the same
    /// identifier and would end too, so this waits until none is about to start.
    pub(super) fn clean_up(&mut self, requests: &mpsc::UnboundedSender<Message>) {
        if !self.early.is_empty() {
            return;
        }
        for (id, method) in std::mem::take(&mut self.given_up) {
            let equal = self.subscriptions.entry(id.clone()).or_default();
            // Goes back only to the last one that is open, so that many end fast.
            equal.truncate(equal.iter().rposition(is_open).map_or(0, |last| last + 1));
            if equal.is_empty() {
                self.subscriptions.remove(&id);
                self.last_call += 1;
                // Nobody waits for the answer.
                let _ = requests.send(request(self.last_call, &method, &json!([id])));
            }
        }
    }

    pub(super) fn answer(&mut self, call: u64, result: impl FnOnce() -> Result<Value>) {
        let Some(Call { answer, effect }) = self.calls.remove(&call) else {
            return;
        };
        let result = result();
        match (&result, effect) {
            (Ok(id), Effect::Start(inbox)) => {
                if let Ok(id) = SubscriptionId::deserialize(id) {
                    self.start(call, id, inbox);
                }
            }
            (Ok(Value::Bool(true)), Effect::Stop(id)) => self.stop(&id),
            (_, Effect::Stop(id)) => {
                // Another request of the program may still end it.
                let same =
                    |call: &Call| matches!(&call.effect, Effect::Stop(other) if *other == id);
                if !self.calls.values().any(same) {
                    let equal = self.subscriptions.get(&id).into_iter().flatten();
                    equal
                        .filter_map(Weak::upgrade)
                        .for_each(|inbox| inbox.stay());
                }
            }
            _ => {}
        }
        self.early.end_call(call);
        if answer.send(result).is_err() {
            self.give_up(call);
        }
    }

    pub(super) fn notify(&mut self, id: SubscriptionId, notification: Notification) {
        if let Some(equal) = self.subscriptions.get_mut(&id) {
            equal.retain(|inbox| {
                let inbox = inbox.upgrade();
                inbox.is_some_and(|inbox| inbox.put(Arc::clone(&notification)))
            });
            if equal.is_empty() {
                self.subscriptions.remove(&id);
            }
        }
        // Also what an open subscription has received, because an equal one may be starting.
        self.early.push(id, notification);
    }

    fn start(&mut self, call: u64, id: SubscriptionId, inbox: Arc<Inbox>) {
        if inbox.begin(self.early.after(call, &id)) {
            let equal = self.subscriptions.entry(id.clone()).or_default();
            // Only when there is no room left, so that many start fast.
            if equal.len() == equal.capacity() {
                equal.retain(is_open);
                equal.reserve(equal.len() + 1);
            }
            equal.push(Arc::downgrade(&inbox));
        }
        self.started.insert(call, (id, inbox));
    }

    /// Ends also an equal subscription that started after the request to end the first one.
    /// The server has ended both, and the program would wait for ever.
    fn stop(&mut self, id: &SubscriptionId) {
        let equal = self.subscriptions.remove(id).unwrap_or_default();
        equal
            .iter()
            .filter_map(Weak::upgrade)
            .for_each(|inbox| inbox.stop());
    }

    /// Returns whether the subscription has ended. It ends here when another one has the
    /// same identifier, because the server would end both.
    pub(super) fn leave(&mut self, id: &SubscriptionId, inbox: &Arc<Inbox>) -> bool {
        inbox.leave();
        if let Some(equal) = self.subscriptions.get_mut(id) {
            // Goes back only to the last other one that is open, so that many end fast.
            let mut own = None;
            while let Some(last) = equal.pop() {
                if ptr::eq(last.as_ptr(), Arc::as_ptr(inbox)) {
                    own = Some(last);
                } else if is_open(&last) {
                    equal.push(last);
                    inbox.end(End::Finished);
                    break;
                }
            }
            if equal.is_empty() {
                equal.extend(own);
            }
        }
        inbox.ended().is_some()
    }

    #[cfg(test)]
    pub(super) fn is_empty(&self) -> bool {
        self.calls.is_empty()
            && self.subscriptions.is_empty()
            && self.started.is_empty()
            && self.given_up.is_empty()
            && self.early.is_empty()
    }

    /// Ends every subscription, because the program has closed the connection or it was lost.
    pub(super) fn end(&mut self, is_closed: bool) {
        let end = if is_closed {
            End::Finished
        } else {
            End::Lost(self.why.clone())
        };
        let all = self.subscriptions.drain().flat_map(|(_, equal)| equal);
        all.filter_map(|inbox| inbox.upgrade())
            .for_each(|inbox| inbox.end(end.clone()));
    }
}

/// The message of one call.
pub(super) fn request(call: u64, method: &str, params: &Value) -> Message {
    let request = json!({"jsonrpc": "2.0", "id": call, "method": method, "params": params});
    Message::text(request.to_string())
}

/// Whether the program still has the subscription, and it has not ended.
fn is_open(inbox: &Weak<Inbox>) -> bool {
    let inbox = inbox.upgrade();
    inbox.is_some_and(|inbox| inbox.ended().is_none())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A program may start an equal subscription again and again, while its server is silent.
    #[test]
    fn a_subscription_that_has_ended_does_not_count() {
        let mut routes = Routes::default();
        let id = SubscriptionId::Number(1);
        let mut call = 0;
        let mut start = |routes: &mut Routes| {
            let inbox = Inbox::new(|_| false, "");
            call += 1;
            routes.start(call, id.clone(), Arc::clone(&inbox));
            (call, inbox)
        };
        let mut all = vec![start(&mut routes).1];
        for last in 0..100 {
            all.push(start(&mut routes).1);
            // The server hears nothing of this, because another one is open.
            assert!(routes.leave(&id, &all[last]));
            // The program does not have this one any more.
            let (call, _) = start(&mut routes);
            routes.give_up(call);
        }
        assert!(routes.subscriptions[&id].len() < 10);
        // Now the server has to end it.
        assert!(!routes.leave(&id, &all[100]));
    }
}
