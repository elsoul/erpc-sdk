//! How the server hears that the program does not have a subscription. Until then, it sends
//! notifications that nobody reads.

#[path = "support/socket.rs"]
#[allow(dead_code)]
mod socket;

use std::{pin::Pin, time::Duration};

use erpc_sdk::{ErpcClient, ErpcErrorCode, Result, RpcSubscription, SubscriptionId};
use futures_util::StreamExt;
use serde_json::{Value, json};

use socket::{
    Socket, accept, answer, next, notify, request, send, slots, soon, start, start_with_timeout,
    subscribe,
};

type Starting<'a> = Pin<Box<dyn Future<Output = Result<RpcSubscription>> + 'a>>;

/// Starts a subscription, up to the request that the server reads.
async fn start_one<'a>(client: &'a ErpcClient, socket: &mut Socket) -> (Starting<'a>, Value) {
    let mut starting: Starting<'a> = Box::pin(slots(client));
    tokio::select! {
        biased;
        _ = &mut starting => panic!("nobody has answered this"),
        request = request(socket) => (starting, request),
    }
}

async fn reply(socket: &mut Socket, request: &Value, key: &str, value: Value) {
    let mut answer = json!({"jsonrpc": "2.0", "id": request["id"]});
    answer[key] = value;
    send(socket, answer).await;
}

/// The next request of the client is the one of this call, so it has sent nothing before. When
/// this returns, the client has read what the server has sent before.
async fn assert_silent(client: &ErpcClient, socket: &mut Socket) {
    let call = client.solana.subscriptions.raw::<u64>("getSlot", json!([]));
    let (slot, _) = tokio::join!(soon(call), answer(socket, "getSlot", json!(5)));
    assert_eq!(slot.unwrap(), 5);
}

/// The client asks the server once to end the subscription with this identifier.
async fn assert_ended(client: &ErpcClient, socket: &mut Socket, id: u64, answer: Value) {
    let request = request(socket).await;
    assert_eq!(request["method"], "slotUnsubscribe");
    assert_eq!(request["params"], json!([id]));
    let key = if answer.is_object() {
        "error"
    } else {
        "result"
    };
    reply(socket, &request, key, answer).await;
    // Nobody hears of the answer.
    assert_silent(client, socket).await;
    assert_silent(client, socket).await;
}

#[tokio::test]
async fn a_subscription_that_the_program_did_not_receive_ends() {
    let (listener, client) = start_with_timeout(Duration::from_secs(1)).await;
    let (mut socket, open) = subscribe(&listener, &client, 1).await;

    let (timed_out, request) = tokio::join!(soon(slots(&client)), request(&mut socket));
    assert_eq!(timed_out.err().unwrap().code(), ErpcErrorCode::Timeout);
    reply(&mut socket, &request, "result", json!(2)).await;
    assert_ended(&client, &mut socket, 2, json!(true)).await;

    let (starting, request) = start_one(&client, &mut socket).await;
    drop(starting);
    reply(&mut socket, &request, "result", json!(3)).await;
    let error = json!({"code": -32602, "message": "Invalid subscription id."});
    assert_ended(&client, &mut socket, 3, error).await;

    // The answer has arrived in time, but the program has not looked at it.
    let (starting, request) = start_one(&client, &mut socket).await;
    reply(&mut socket, &request, "result", json!(4)).await;
    assert_silent(&client, &mut socket).await;
    assert_silent(&client, &mut socket).await;
    drop(starting);
    assert_ended(&client, &mut socket, 4, json!(false)).await;

    notify(&mut socket, 1, json!("still open")).await;
    assert_eq!(next(&open).await.unwrap(), "still open");
}

/// A Solana node gives equal subscriptions of one connection the same identifier, and one
/// request to unsubscribe ends them all.
#[tokio::test]
async fn a_program_that_starts_an_equal_subscription_again_keeps_it() {
    let (listener, client) = start().await;
    let (mut socket, _other) = subscribe(&listener, &client, 1).await;
    let (starting, given_up) = start_one(&client, &mut socket).await;
    drop(starting);
    let (again, request) = start_one(&client, &mut socket).await;
    for request in [given_up, request] {
        reply(&mut socket, &request, "result", json!(2)).await;
    }
    let again = soon(again).await.unwrap();
    assert_silent(&client, &mut socket).await;
    notify(&mut socket, 2, json!("still open")).await;
    assert_eq!(next(&again).await.unwrap(), "still open");
}

#[tokio::test]
async fn the_server_hears_of_it_when_no_subscription_starts_any_more() {
    // The server may give the last one an identifier that the program has given up.
    let answered = Some(("result", json!(1)));
    let refused = Some(("error", json!({"code": 1, "message": "no"})));
    for (last, ended) in [
        (answered, vec![2]),
        (refused, vec![1, 2]),
        (None, vec![1, 2]),
    ] {
        let (listener, client) = start().await;
        let (mut socket, open) = subscribe(&listener, &client, 1).await;
        let (starting, given_up) = start_one(&client, &mut socket).await;
        drop(starting);
        let (starting, request) = start_one(&client, &mut socket).await;
        reply(&mut socket, &given_up, "result", json!(2)).await;
        drop(open);
        assert_silent(&client, &mut socket).await;
        assert_silent(&client, &mut socket).await;

        let _received = if let Some((key, value)) = last {
            reply(&mut socket, &request, key, value).await;
            soon(starting).await.ok()
        } else {
            drop(starting);
            None
        };
        let mut heard = Vec::new();
        for _ in &ended {
            let params = answer(&mut socket, "slotUnsubscribe", json!(true)).await;
            heard.push(params[0].as_u64().unwrap());
        }
        heard.sort_unstable();
        assert_eq!(heard, ended);
        assert_silent(&client, &mut socket).await;
    }
}

#[tokio::test]
async fn an_open_subscription_does_not_end_with_an_equal_one_that_was_given_up() {
    let (listener, client) = start().await;
    let (mut socket, open) = subscribe(&listener, &client, 1).await;
    let (starting, given_up) = start_one(&client, &mut socket).await;
    drop(starting);
    reply(&mut socket, &given_up, "result", json!(1)).await;
    assert_silent(&client, &mut socket).await;
    assert_silent(&client, &mut socket).await;
    notify(&mut socket, 1, json!("still open")).await;
    assert_eq!(next(&open).await.unwrap(), "still open");
}

#[tokio::test]
async fn dropping_a_subscription_ends_it() {
    /// Compiles only while `RpcSubscription` itself has no `Drop`.
    fn take_id(subscription: RpcSubscription) -> SubscriptionId {
        subscription.id
    }
    let (listener, client) = start().await;
    let (mut socket, first) = subscribe(&listener, &client, 1).await;
    let server = answer(&mut socket, "slotSubscribe", json!(1));
    let (second, _) = tokio::join!(slots(&client), server);
    let second = second.unwrap();
    drop(first);
    assert_silent(&client, &mut socket).await;
    notify(&mut socket, 1, json!("still open")).await;
    assert_eq!(next(&second).await.unwrap(), "still open");

    // Another call that waits does not matter, and gets its own answer.
    let call = client.solana.subscriptions.raw::<u64>("getSlot", json!([]));
    let server = async {
        let waiting = request(&mut socket).await;
        // This thread has no runtime.
        let id = std::thread::spawn(|| take_id(second)).join().unwrap();
        assert_eq!(id, SubscriptionId::Number(1));
        let params = answer(&mut socket, "slotUnsubscribe", json!(true)).await;
        assert_eq!(params, json!([1]));
        reply(&mut socket, &waiting, "result", json!(5)).await;
    };
    let (slot, ()) = tokio::join!(soon(call), server);
    assert_eq!(slot.unwrap(), 5);
    assert_silent(&client, &mut socket).await;
}

#[tokio::test]
async fn dropping_a_subscription_ends_it_also_after_a_refusal() {
    let (listener, client) = start().await;
    let (mut socket, open) = subscribe(&listener, &client, 1).await;
    let error = json!({"code": -32005, "message": "busy"});
    for (key, refusal) in [("result", json!(false)), ("error", error)] {
        let server = async {
            let request = request(&mut socket).await;
            reply(&mut socket, &request, key, refusal).await;
        };
        let (unsubscribed, ()) = tokio::join!(open.unsubscribe(), server);
        assert!(!unsubscribed.is_ok_and(|ended| ended));
    }
    drop(open);
    assert_ended(&client, &mut socket, 1, json!(true)).await;
}

#[tokio::test]
async fn dropping_a_subscription_that_has_ended_sends_nothing() {
    let (listener, client) = start().await;
    let (mut socket, ended) = subscribe(&listener, &client, 1).await;
    let server = answer(&mut socket, "slotUnsubscribe", json!(true));
    let (unsubscribed, _) = tokio::join!(ended.unsubscribe(), server);
    assert!(unsubscribed.unwrap());
    drop(ended);
    assert_silent(&client, &mut socket).await;

    // The server has the request, but the program has not waited for the answer.
    let server = answer(&mut socket, "slotSubscribe", json!(2));
    let (asked, _) = tokio::join!(slots(&client), server);
    let asked = asked.unwrap();
    tokio::select! {
        biased;
        _ = asked.unsubscribe() => panic!("nobody has answered this"),
        _ = request(&mut socket) => {}
    }
    drop(asked);
    assert_silent(&client, &mut socket).await;

    // The server ends this one with its only result.
    let subscriptions = &client.solana.subscriptions;
    let server = answer(&mut socket, "signatureSubscribe", json!(3));
    let (result, _) = tokio::join!(subscriptions.signature_subscribe("x", None), server);
    let result = result.unwrap();
    notify(&mut socket, 3, json!({"value": {"err": null}})).await;
    next(&result).await.unwrap();
    drop(result);
    assert_silent(&client, &mut socket).await;

    // Everything ends with the connection.
    let mut open = Vec::new();
    for id in [4, 5] {
        let server = answer(&mut socket, "slotSubscribe", json!(id));
        let (subscription, _) = tokio::join!(slots(&client), server);
        open.push(subscription.unwrap());
    }
    client.close().await;
    drop(open);
    let last = soon(socket.next()).await.unwrap().unwrap();
    assert!(last.is_close(), "{last:?}");
}

/// The identifiers of Ethereum are texts, and each subscription has its own.
#[tokio::test]
async fn an_ethereum_subscription_ends_with_its_own_method() {
    let (listener, client) = start().await;
    let subscriptions = &client.ethereum.subscriptions;
    let server = async {
        let mut socket = accept(&listener).await;
        answer(&mut socket, "eth_subscribe", json!("0xa")).await;
        socket
    };
    let heads = subscriptions.subscribe("newHeads", Vec::new());
    let (mut socket, heads) = tokio::join!(server, heads);
    drop(heads.unwrap());
    let params = answer(&mut socket, "eth_unsubscribe", json!(true)).await;
    assert_eq!(params, json!(["0xa"]));
}
