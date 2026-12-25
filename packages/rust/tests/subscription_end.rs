//! How a subscription ends, and what its program still receives.

#[path = "support/socket.rs"]
#[allow(dead_code)]
mod socket;

use std::{pin::pin, time::Duration};

use erpc_sdk::ErpcError;
use futures_util::StreamExt;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::tungstenite::protocol::CloseFrame;

use socket::{
    ENDED, Socket, accept, answer, assert_finished, assert_lost, assert_transport, next, notify,
    request, send, slots, soon, start, start_with_timeout, subscribe,
};

/// Sends an empty pong, which works for as long as the client has not left.
async fn pong(socket: &mut Socket) -> std::io::Result<()> {
    socket.get_mut().write_all(&[0x8a, 0]).await?;
    tokio::time::sleep(Duration::from_millis(50)).await;
    Ok(())
}

#[tokio::test]
async fn a_lost_connection_ends_its_subscriptions() {
    let (listener, client) = start().await;
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    notify(&mut socket, 1, json!("the last one")).await;
    drop(socket);

    assert_eq!(next(&subscription).await.unwrap(), "the last one");
    assert_lost(&subscription).await;
    // Nothing is sent for it: the next connection may use the id for another subscription.
    assert!(soon(subscription.unsubscribe()).await.unwrap());
    drop(subscription);

    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    notify(&mut socket, 1, json!("a new connection")).await;
    assert_eq!(next(&subscription).await.unwrap(), "a new connection");

    let server = async {
        assert_eq!(request(&mut socket).await["method"], "slotUnsubscribe");
        drop(socket);
    };
    let (unsubscribed, ()) = tokio::join!(soon(subscription.unsubscribe()), server);
    assert_transport(unsubscribed, "ERPC WebSocket connection closed");
}

#[tokio::test]
async fn close_ends_everything_without_an_answer_of_the_server() {
    let (listener, client) = start().await;
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    let call = client
        .solana
        .subscriptions
        .raw::<Value>("getSlot", json!([]));
    let close = async {
        assert_eq!(request(&mut socket).await["method"], "getSlot");
        client.close().await;
    };
    let (ended, call, ()) = tokio::join!(next(&subscription), soon(call), close);
    assert_transport(ended, ENDED);
    assert_transport(call, "ERPC WebSocket connection closed");
    assert_finished(&subscription).await;
    assert!(soon(subscription.unsubscribe()).await.unwrap());

    let last = soon(socket.next()).await.unwrap().unwrap();
    assert!(last.is_close(), "{last:?}");
    // The client stays in the background, so that the server can close its side.
    pong(&mut socket).await.unwrap();
    pong(&mut socket).await.unwrap();
}

/// The program does not look at the call while it closes the client, as in the other arm of a
/// `select!`. The server may answer before it does.
#[tokio::test]
async fn the_answer_to_close_is_not_why_the_connection_has_ended() {
    let (listener, client) = start().await;
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    let subscriptions = &client.solana.subscriptions;
    let mut call = pin!(subscriptions.raw::<Value>("getSlot", json!([])));
    tokio::select! {
        _ = &mut call => panic!("nobody has answered"),
        _ = request(&mut socket) => {}
    }
    client.close().await;
    let (code, reason) = (1000.into(), "".into());
    let answer = CloseFrame { code, reason };
    socket.close(Some(answer)).await.unwrap();
    // The client reads this in the background.
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_transport(soon(call).await, "ERPC WebSocket connection closed");
    assert_finished(&subscription).await;
}

/// The program keeps the calls, but does not look at them while it closes the client, as in
/// the other arm of a `select!`.
#[tokio::test]
async fn close_ends_the_calls_that_wait_for_a_connection() {
    let (listener, client) = start().await;
    let mut calls = pin!(async { tokio::join!(slots(&client), slots(&client)) });
    let (mut opening, _) = tokio::select! {
        _ = &mut calls => panic!("nobody has answered"),
        accepted = listener.accept() => accepted.unwrap(),
    };
    soon(client.close()).await;
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    let (first, second) = soon(calls).await;
    for ended in [first, second] {
        assert_transport(ended.map(|_| ()), "ERPC WebSocket connection closed");
    }
    let mut request = Vec::new();
    soon(opening.read_to_end(&mut request)).await.unwrap();
    notify(&mut socket, 1, json!("still open")).await;
    assert_eq!(next(&subscription).await.unwrap(), "still open");
}

#[tokio::test]
async fn a_call_that_stops_waiting_for_a_connection_leaves_none_open() {
    let (listener, client) = start().await;
    let (mut opening, _) = tokio::select! {
        _ = slots(&client) => panic!("nobody has answered"),
        accepted = listener.accept() => accepted.unwrap(),
    };
    soon(opening.read_to_end(&mut Vec::new())).await.unwrap();
    subscribe(&listener, &client, 1).await;
}

#[tokio::test]
async fn the_end_does_not_overtake_what_has_arrived() {
    for reset in [true, false] {
        let (listener, client) = start().await;
        let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
        // The client does not get a chance to read these before the end.
        for number in 0..3 {
            notify(&mut socket, 1, json!(number)).await;
        }
        if reset {
            socket.get_ref().set_zero_linger().unwrap();
            drop(socket);
            let subscriptions = &client.solana.subscriptions;
            let call = Box::pin(subscriptions.raw::<Value>("getSlot", json!([])));
            assert_transport(soon(call).await, "ERPC WebSocket connection closed");
        } else {
            client.close().await;
        }
        for number in 0..3 {
            assert_eq!(next(&subscription).await.unwrap(), number);
        }
        if reset {
            assert_lost(&subscription).await;
        } else {
            assert_finished(&subscription).await;
        }
    }
}

#[tokio::test]
async fn the_end_does_not_overtake_an_answer() {
    for _ in 0..8 {
        let (listener, client) = start().await;
        let server = async {
            let mut socket = accept(&listener).await;
            answer(&mut socket, "getSlot", json!(5)).await;
        };
        let call = client.solana.subscriptions.raw::<u64>("getSlot", json!([]));
        let (slot, ()) = tokio::join!(soon(call), server);
        assert_eq!(slot.unwrap(), 5);
    }
}

#[tokio::test]
async fn unsubscribe_ends_one_subscription() {
    let (listener, client) = start().await;
    let (mut socket, first) = subscribe(&listener, &client, 1).await;
    let server = answer(&mut socket, "slotSubscribe", json!(2));
    let (second, _) = tokio::join!(slots(&client), server);
    let second = second.unwrap();

    let server = answer(&mut socket, "slotUnsubscribe", json!(true));
    let (ended, unsubscribed, params) = tokio::join!(next(&first), first.unsubscribe(), server);
    assert!(unsubscribed.unwrap());
    assert_eq!(params, json!([1]));
    assert_transport(ended, ENDED);
    // No second request.
    assert!(soon(first.unsubscribe()).await.unwrap());

    // The server may use the identifier again.
    notify(&mut socket, 1, json!("for another one")).await;
    notify(&mut socket, 2, json!("still open")).await;
    assert_eq!(next(&second).await.unwrap(), "still open");
    assert_finished(&first).await;
}

#[tokio::test]
async fn a_subscription_that_the_server_does_not_end_stays_open() {
    let (listener, client) = start().await;
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    let server = answer(&mut socket, "slotUnsubscribe", json!(false));
    let (unsubscribed, _) = tokio::join!(subscription.unsubscribe(), server);
    assert!(!unsubscribed.unwrap());

    let server = async {
        let request = request(&mut socket).await;
        let error = json!({"code": -32602, "message": "Invalid subscription id."});
        let answer = json!({"jsonrpc": "2.0", "id": request["id"], "error": error});
        send(&mut socket, answer).await;
    };
    let (unsubscribed, ()) = tokio::join!(subscription.unsubscribe(), server);
    let error = unsubscribed.unwrap_err();
    assert!(matches!(error, ErpcError::JsonRpc { .. }), "{error:?}");
    notify(&mut socket, 1, json!("still open")).await;
    assert_eq!(next(&subscription).await.unwrap(), "still open");
}

/// The server has ended the subscription, so no notification would end the wait.
#[tokio::test]
async fn unsubscribe_counts_when_the_program_has_stopped_waiting_for_the_answer() {
    let (listener, client) = start().await;
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    let request = tokio::select! {
        biased;
        _ = subscription.unsubscribe() => panic!("nobody has answered this"),
        request = request(&mut socket) => request,
    };
    let answer = json!({"jsonrpc": "2.0", "id": request["id"], "result": true});
    send(&mut socket, answer).await;
    assert_finished(&subscription).await;
}

/// The server refuses the first request, and the second one ends the subscription.
#[tokio::test]
async fn unsubscribe_counts_when_an_earlier_request_was_refused() {
    let (listener, client) = start().await;
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    let first = tokio::select! {
        biased;
        _ = subscription.unsubscribe() => panic!("nobody has answered this"),
        request = request(&mut socket) => request,
    };
    let server = async {
        let second = request(&mut socket).await;
        for (request, ended) in [(first, false), (second, true)] {
            let answer = json!({"jsonrpc": "2.0", "id": request["id"], "result": ended});
            send(&mut socket, answer).await;
        }
    };
    let (unsubscribed, ()) = tokio::join!(subscription.unsubscribe(), server);
    assert!(unsubscribed.unwrap());
    assert_finished(&subscription).await;
}

#[tokio::test]
async fn unsubscribe_does_not_fail_when_the_client_closes_first() {
    let (listener, client) = start().await;
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    let close = async {
        assert_eq!(request(&mut socket).await["method"], "slotUnsubscribe");
        client.close().await;
    };
    let (unsubscribed, ()) = tokio::join!(soon(subscription.unsubscribe()), close);
    assert!(unsubscribed.unwrap());

    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    client.close().await;
    assert!(soon(subscription.unsubscribe()).await.unwrap());
    let last = soon(socket.next()).await.unwrap().unwrap();
    assert!(last.is_close(), "{last:?}");
}

#[tokio::test]
async fn unsubscribe_keeps_what_has_arrived() {
    let (listener, client) = start().await;
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    for number in 0..256 {
        notify(&mut socket, 1, json!(number)).await;
    }
    let server = answer(&mut socket, "slotUnsubscribe", json!(true));
    let (unsubscribed, _) = tokio::join!(subscription.unsubscribe(), server);
    assert!(unsubscribed.unwrap());
    let other_task = tokio::spawn(async {});
    for number in 0..256 {
        assert_eq!(next(&subscription).await.unwrap(), number);
    }
    // A program that always finds a notification does not keep its thread for itself.
    assert!(other_task.is_finished());
    assert_finished(&subscription).await;
}

#[tokio::test]
async fn a_new_connection_does_not_reach_the_subscriptions_of_the_last_one() {
    let (listener, client) = start().await;
    let (_socket, old) = subscribe(&listener, &client, 1).await;
    client.close().await;
    let (mut socket, new) = subscribe(&listener, &client, 1).await;
    notify(&mut socket, 1, json!("for the new one")).await;
    assert_eq!(next(&new).await.unwrap(), "for the new one");
    assert_finished(&old).await;
    // This does not end the new one, which has the same id.
    assert!(soon(old.unsubscribe()).await.unwrap());
    notify(&mut socket, 1, json!("still open")).await;
    assert_eq!(next(&new).await.unwrap(), "still open");
}

#[tokio::test]
async fn a_client_that_is_dropped_closes_its_connection() {
    let (listener, client) = start().await;
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    drop(client);
    notify(&mut socket, 1, json!("still open")).await;
    assert_eq!(next(&subscription).await.unwrap(), "still open");
    drop(subscription);
    let last = soon(socket.next()).await.unwrap().unwrap();
    assert!(last.is_close(), "{last:?}");
}

#[tokio::test]
async fn a_server_that_does_nothing_is_left_after_the_time_limit() {
    let (listener, client) = start_with_timeout(Duration::from_secs(1)).await;
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    // The network does not take this much, so the client cannot finish the request.
    let large = json!(["x".repeat(20_000_000)]);
    let call = client.solana.subscriptions.raw::<Value>("getSlot", large);
    let call = tokio::time::timeout(Duration::from_millis(100), call).await;
    // On a busy computer, the time limit of the client may end it first.
    assert!(!matches!(call, Ok(Ok(_))));
    drop((client, subscription));
    soon(async { while pong(&mut socket).await.is_ok() {} }).await;
}
