//! What a subscription receives from the messages of its server.

#[path = "support/socket.rs"]
#[allow(dead_code)]
mod socket;

use erpc_sdk::ErpcError;
use serde_json::json;

use socket::{
    accept, answer, assert_finished, assert_lost, assert_transport, next, notify, request, send,
    slots, soon, start, subscribe,
};

#[tokio::test]
async fn a_message_that_is_not_for_a_subscription_does_not_reach_it() {
    let (listener, client) = start().await;
    let server = async {
        let mut socket = accept(&listener).await;
        answer(&mut socket, "slotSubscribe", json!(1)).await;
        let params = json!({"subscription": 1, "result": "wrong"});
        for message in [
            json!({"jsonrpc": "1.0", "method": "slotNotification", "params": params}),
            json!({"jsonrpc": "2.0", "params": params}),
            json!({"jsonrpc": "2.0", "id": 7, "method": "slotNotification", "params": params}),
            json!({"jsonrpc": "2.0", "method": "slotNotification", "params": [1, "wrong"]}),
            json!({"jsonrpc": "2.0", "method": "slotNotification", "params": {"result": "wrong"}}),
            json!("wrong"),
        ] {
            send(&mut socket, message).await;
        }
        let method = "slotNotification";
        let empty = json!({"jsonrpc": "2.0", "method": method, "params": {"subscription": 1}});
        send(&mut socket, empty).await;
        notify(&mut socket, 1, json!("right")).await;
        socket
    };
    let (_socket, subscription) = tokio::join!(server, slots(&client));
    let subscription = subscription.unwrap();
    let error = next(&subscription).await.unwrap_err();
    assert!(
        matches!(&error, ErpcError::InvalidResponse(text) if text == "ERPC returned an invalid notification"),
        "{error:?}"
    );
    assert_eq!(next(&subscription).await.unwrap(), "right");
}

/// The library takes at most 16 MiB in one frame, if nobody tells it otherwise.
#[tokio::test]
async fn a_large_message_arrives() {
    let large = "a".repeat(16 << 20);
    let (listener, client) = start().await;
    let server = async {
        let mut socket = accept(&listener).await;
        answer(&mut socket, "slotSubscribe", json!(1)).await;
        notify(&mut socket, 1, json!(large)).await;
        socket
    };
    let (_socket, subscription) = tokio::join!(server, slots(&client));
    let result = next(&subscription.unwrap()).await.unwrap();
    assert!(result == large.as_str(), "it is not the text that was sent");
}

#[tokio::test]
async fn an_error_does_not_show_the_key() {
    let (listener, client) = start().await;
    let server = async {
        let mut socket = accept(&listener).await;
        let request = request(&mut socket).await;
        let error = json!({"code": -32000, "message": "no access with key", "data": ["key"]});
        let answer = json!({"jsonrpc": "2.0", "id": request["id"], "error": error});
        send(&mut socket, answer).await;
        socket
    };
    let (_socket, subscription) = tokio::join!(server, slots(&client));
    match subscription.err() {
        Some(ErpcError::JsonRpc { message, data, .. }) => {
            assert_eq!(message, "no access with [REDACTED]");
            assert_eq!(data, Some(json!(["[REDACTED]"])));
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_slow_subscription_learns_how_many_notifications_it_missed() {
    let (listener, client) = start().await;
    let (mut socket, slow) = subscribe(&listener, &client, 1).await;
    let (other, _) = tokio::join!(
        slots(&client),
        answer(&mut socket, "slotSubscribe", json!(2))
    );
    let other = other.unwrap();
    notify(&mut socket, 2, json!("one")).await;
    for number in 0..300 {
        notify(&mut socket, 1, json!(number)).await;
    }
    // This answer comes after the notifications, so they have all arrived.
    let (current, _) = tokio::join!(
        soon(client.solana.subscriptions.raw::<u64>("getSlot", json!([]))),
        answer(&mut socket, "getSlot", json!(5))
    );
    assert_eq!(current.unwrap(), 5);

    let error = next(&slow).await.unwrap_err();
    assert_eq!(error.missed_notifications(), Some(44));
    let missed = "ERPC WebSocket subscription missed 44 of its notifications";
    assert_transport(Err::<(), _>(error), missed);
    for number in 44..300 {
        assert_eq!(next(&slow).await.unwrap(), number);
    }
    // A busy subscription does not cost another one its notifications.
    assert_eq!(next(&other).await.unwrap(), "one");
}

/// A Solana node gives equal subscriptions of one connection the same identifier. It sends
/// a notification once, and one request to unsubscribe ends them all.
#[tokio::test]
async fn one_of_two_equal_subscriptions_ends_alone() {
    let (listener, client) = start().await;
    let (mut socket, first) = subscribe(&listener, &client, 1).await;
    let server = answer(&mut socket, "slotSubscribe", json!(1));
    let (second, _) = tokio::join!(slots(&client), server);
    let second = second.unwrap();
    notify(&mut socket, 1, json!("for both")).await;
    assert_eq!(next(&first).await.unwrap(), "for both");
    assert_eq!(next(&second).await.unwrap(), "for both");

    // The server hears nothing of this.
    assert!(soon(first.unsubscribe()).await.unwrap());
    notify(&mut socket, 1, json!("still open")).await;
    assert_eq!(next(&second).await.unwrap(), "still open");
    assert_finished(&first).await;

    let server = answer(&mut socket, "slotUnsubscribe", json!(true));
    let (unsubscribed, params) = tokio::join!(second.unsubscribe(), server);
    assert!(unsubscribed.unwrap());
    assert_eq!(params, json!([1]));
    assert_finished(&second).await;

    // One that nobody has any more does not count.
    let mut equal = Vec::new();
    for _ in 0..2 {
        let server = answer(&mut socket, "slotSubscribe", json!(1));
        let (subscription, _) = tokio::join!(slots(&client), server);
        equal.push(subscription.unwrap());
    }
    let last = equal.pop().unwrap();
    drop(equal);
    let server = answer(&mut socket, "slotUnsubscribe", json!(true));
    let (unsubscribed, _) = tokio::join!(last.unsubscribe(), server);
    assert!(unsubscribed.unwrap());
}

#[tokio::test]
async fn an_open_subscription_does_not_take_a_notification_from_an_equal_one_that_starts() {
    let (listener, client) = start().await;
    let (mut socket, open) = subscribe(&listener, &client, 1).await;
    let server = async {
        let request = request(&mut socket).await;
        notify(&mut socket, 1, json!("for both")).await;
        let answer = json!({"jsonrpc": "2.0", "id": request["id"], "result": 1});
        send(&mut socket, answer).await;
        notify(&mut socket, 1, json!("later")).await;
    };
    let (starting, ()) = tokio::join!(slots(&client), server);
    for subscription in [open, starting.unwrap()] {
        assert_eq!(next(&subscription).await.unwrap(), "for both");
        assert_eq!(next(&subscription).await.unwrap(), "later");
    }
}

#[tokio::test]
async fn an_equal_subscription_that_the_server_ended_too_does_not_wait_for_ever() {
    let (listener, client) = start().await;
    let (mut socket, first) = subscribe(&listener, &client, 1).await;
    let server = async {
        answer(&mut socket, "slotSubscribe", json!(1)).await;
        answer(&mut socket, "slotUnsubscribe", json!(true)).await;
    };
    // The second one starts before the server reads the request to end the first one.
    let (second, unsubscribed, ()) = tokio::join!(slots(&client), first.unsubscribe(), server);
    assert!(unsubscribed.unwrap());
    assert_finished(&first).await;
    let second = second.unwrap();
    assert_lost(&second).await;
    assert!(soon(second.unsubscribe()).await.unwrap());
}

/// The server ends both with the first request, and does not know the second one any more.
#[tokio::test]
async fn unsubscribe_does_not_fail_when_an_equal_subscription_ends_this_one_too() {
    let (listener, client) = start().await;
    let (mut socket, first) = subscribe(&listener, &client, 1).await;
    let mut second = Box::pin(slots(&client));
    let (starts, ends) = tokio::select! {
        biased;
        _ = &mut second => panic!("nobody has answered this"),
        _ = first.unsubscribe() => panic!("nobody has answered this"),
        requests = async { (request(&mut socket).await, request(&mut socket).await) } => requests,
    };
    // The program has stopped waiting for the first one, and does not have it any more.
    drop(first);
    let server = async {
        let answer = json!({"jsonrpc": "2.0", "id": starts["id"], "result": 1});
        send(&mut socket, answer).await;
        let request = request(&mut socket).await;
        let answer = json!({"jsonrpc": "2.0", "id": ends["id"], "result": true});
        send(&mut socket, answer).await;
        let error = json!({"code": -32602, "message": "Invalid subscription id."});
        let answer = json!({"jsonrpc": "2.0", "id": request["id"], "error": error});
        send(&mut socket, answer).await;
    };
    let unsubscribe = async {
        let second = second.await.unwrap();
        (second.unsubscribe().await, second)
    };
    let ((unsubscribed, second), ()) = tokio::join!(unsubscribe, server);
    assert!(unsubscribed.unwrap());
    assert_finished(&second).await;
}

#[tokio::test]
async fn a_notification_may_come_before_the_answer_that_names_its_subscription() {
    let (listener, client) = start().await;
    let (mut socket, _first) = subscribe(&listener, &client, 1).await;
    let server = async {
        let request = request(&mut socket).await;
        notify(&mut socket, 3, json!("for nobody")).await;
        // One more than a subscription keeps.
        for number in 0..=256 {
            notify(&mut socket, 2, json!(number)).await;
        }
        let answer = json!({"jsonrpc": "2.0", "id": request["id"], "result": 2});
        send(&mut socket, answer).await;
    };
    let (second, ()) = tokio::join!(slots(&client), server);
    let second = second.unwrap();
    let missed = "ERPC WebSocket subscription missed 1 of its notifications";
    assert_transport(next(&second).await, missed);
    for number in 1..=256 {
        assert_eq!(next(&second).await.unwrap(), number);
    }
    notify(&mut socket, 3, json!("for nobody")).await;
    notify(&mut socket, 2, json!("later")).await;
    assert_eq!(next(&second).await.unwrap(), "later");

    let server = answer(&mut socket, "slotSubscribe", json!(3));
    let (third, _) = tokio::join!(slots(&client), server);
    notify(&mut socket, 3, json!("for the third one")).await;
    let first = next(&third.unwrap()).await;
    assert_eq!(first.unwrap(), "for the third one");
}

#[tokio::test]
async fn a_subscription_receives_what_comes_after_its_request() {
    for newest_first in [false, true] {
        let (listener, client) = start().await;
        let (mut socket, _open) = subscribe(&listener, &client, 1).await;
        let server = async {
            let mut answers = Vec::new();
            answers.push((request(&mut socket).await, 2));
            notify(&mut socket, 2, json!("first")).await;
            // More than a subscription keeps. The newest one has not missed any of these.
            for _ in 0..=256 {
                notify(&mut socket, 3, json!("too early")).await;
            }
            answer(&mut socket, "getSlot", json!(5)).await;
            answers.push((request(&mut socket).await, 3));
            notify(&mut socket, 3, json!("first")).await;
            notify(&mut socket, 2, json!("second")).await;
            notify(&mut socket, 3, json!("second")).await;
            if newest_first {
                answers.reverse();
            }
            for (request, id) in answers {
                let answer = json!({"jsonrpc": "2.0", "id": request["id"], "result": id});
                send(&mut socket, answer).await;
            }
        };
        let newest = async {
            // The answer to this comes after the notifications before it.
            let current = client.solana.subscriptions.raw::<u64>("getSlot", json!([]));
            assert_eq!(current.await.unwrap(), 5);
            slots(&client).await
        };
        let (oldest, newest, ()) = tokio::join!(slots(&client), newest, server);
        for subscription in [oldest.unwrap(), newest.unwrap()] {
            assert_eq!(next(&subscription).await.unwrap(), "first");
            assert_eq!(next(&subscription).await.unwrap(), "second");
        }
    }
}

#[tokio::test]
async fn a_program_may_stop_waiting_for_a_subscription() {
    let (listener, client) = start().await;
    let (mut socket, _open) = subscribe(&listener, &client, 1).await;
    let server = async {
        request(&mut socket).await;
        notify(&mut socket, 4, json!("too early")).await;
        answer(&mut socket, "getSlot", json!(5)).await;
    };
    let gives_up = async {
        tokio::select! {
            biased;
            _ = slots(&client) => panic!("nobody has answered this"),
            current = client.solana.subscriptions.raw::<u64>("getSlot", json!([])) => current,
        }
    };
    let (current, ()) = tokio::join!(gives_up, server);
    assert_eq!(current.unwrap(), 5);
    let server = answer(&mut socket, "slotSubscribe", json!(4));
    let (subscription, _) = tokio::join!(slots(&client), server);
    notify(&mut socket, 4, json!("in time")).await;
    assert_eq!(next(&subscription.unwrap()).await.unwrap(), "in time");
}
