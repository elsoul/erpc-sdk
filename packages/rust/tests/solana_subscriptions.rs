//! The Solana subscriptions with a method of their own. All languages share the cases.

#[path = "support/socket.rs"]
#[allow(dead_code)]
mod socket;

use erpc_sdk::{
    ErpcClient, ErpcErrorCode, Result, RpcSubscription, SolanaContextResult, SolanaKeyedAccount,
    SolanaLogsFilter, SolanaSignatureResult, SolanaSlotNotification, SolanaTransactionLogs,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

use socket::{accept, answer, notify, request, send, soon, start};

/// Calls the method of a shared case with the arguments of the case.
async fn subscribe(client: &ErpcClient, case: &Value) -> Result<RpcSubscription> {
    let (subscriptions, call) = (&client.solana.subscriptions, &case["call"]);
    let text = |name: &str| call[name].as_str().unwrap();
    let options = call.get("options").cloned();
    match case["subscribe"].as_str().unwrap() {
        "slotSubscribe" => subscriptions.slot_subscribe().await,
        "rootSubscribe" => subscriptions.root_subscribe().await,
        "logsSubscribe" => {
            let filter = SolanaLogsFilter::deserialize(&call["filter"]).unwrap();
            subscriptions.logs_subscribe(filter, options).await
        }
        "programSubscribe" => {
            let program = text("program");
            subscriptions.program_subscribe(program, options).await
        }
        _ => {
            let signature = text("signature");
            subscriptions.signature_subscribe(signature, options).await
        }
    }
}

/// Reads a notification as the type of its subscription, and writes it as JSON again.
async fn next(subscription: &RpcSubscription, case: &Value) -> Option<Value> {
    async fn read<T: DeserializeOwned + Serialize>(from: &RpcSubscription) -> Option<Value> {
        let notification = soon(from.try_next::<T>()).await.unwrap()?;
        Some(serde_json::to_value(notification).unwrap())
    }
    match case["subscribe"].as_str().unwrap() {
        "slotSubscribe" => read::<SolanaSlotNotification>(subscription).await,
        "rootSubscribe" => read::<u64>(subscription).await,
        "logsSubscribe" => read::<SolanaContextResult<SolanaTransactionLogs>>(subscription).await,
        "programSubscribe" => read::<SolanaContextResult<SolanaKeyedAccount>>(subscription).await,
        _ => read::<SolanaContextResult<SolanaSignatureResult>>(subscription).await,
    }
}

/// The answers of a node have no version here, and the type always writes one.
fn as_written(notification: &Value) -> Value {
    let mut notification = notification.clone();
    if let Some(context) = notification.get_mut("context") {
        context["apiVersion"] = Value::Null;
    }
    notification
}

#[tokio::test]
async fn the_shared_cases() {
    let fixture = include_str!("../../../registry/fixtures/solana-subscription-cases.json");
    let fixture: Value = serde_json::from_str(fixture).unwrap();
    let cases = fixture["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 7);
    for (id, case) in (1..).zip(cases) {
        println!("{}", case["caseId"]);
        let (listener, client) = start().await;
        let method = case["subscribe"].as_str().unwrap();
        let server = async {
            let mut socket = accept(&listener).await;
            let params = answer(&mut socket, method, json!(id)).await;
            assert_eq!(params, case["params"]);
            socket
        };
        let (mut socket, subscription) = tokio::join!(server, subscribe(&client, case));
        let subscription = subscription.unwrap();

        let notifications = case["notifications"].as_array().unwrap();
        for notification in notifications {
            notify(&mut socket, id, notification.clone()).await;
        }
        assert_eq!(case["delivered"], notifications.len());
        for notification in notifications {
            let read = next(&subscription, case).await;
            assert_eq!(read, Some(as_written(notification)));
        }

        if case["ends"] == true {
            assert_eq!(next(&subscription, case).await, None);
            // The server may use the identifier again.
            notify(&mut socket, id, notifications[0].clone()).await;
            assert!(soon(subscription.unsubscribe()).await.unwrap());
            // The next request of the client is this one.
            let subscriptions = &client.solana.subscriptions;
            let call = subscriptions.raw::<u64>("getSlot", json!([]));
            let (slot, _) = tokio::join!(call, answer(&mut socket, "getSlot", json!(5)));
            assert_eq!(slot.unwrap(), 5);
        } else {
            let method = case["unsubscribe"].as_str().unwrap();
            let server = answer(&mut socket, method, json!(true));
            let (unsubscribed, params) = tokio::join!(subscription.unsubscribe(), server);
            assert!(unsubscribed.unwrap());
            assert_eq!(params, json!([id]));
        }
        assert_eq!(next(&subscription, case).await, None);
        let end = soon(subscription.next::<Value>()).await.unwrap_err();
        assert_eq!(end.code(), ErpcErrorCode::Transport);
        assert_eq!(end.to_string(), "ERPC WebSocket notification stream closed");
    }
}

fn succeeded() -> Value {
    json!({"context": {"slot": 1}, "value": {"err": null}})
}

async fn read(subscription: &RpcSubscription) -> Option<Value> {
    soon(subscription.try_next()).await.unwrap()
}

/// This is what `raw_subscribe` did before `signature_subscribe` was there.
#[tokio::test]
async fn raw_subscribe_does_not_know_the_last_notification() {
    let (listener, client) = start().await;
    let server = async {
        let mut socket = accept(&listener).await;
        answer(&mut socket, "signatureSubscribe", json!(1)).await;
        socket
    };
    let (subscribe, unsubscribe) = ("signatureSubscribe", "signatureUnsubscribe");
    let subscriptions = &client.solana.subscriptions;
    let subscription = subscriptions.raw_subscribe(subscribe, json!(["signature"]), unsubscribe);
    let (mut socket, subscription) = tokio::join!(server, subscription);
    let subscription = subscription.unwrap();
    for _ in 0..2 {
        notify(&mut socket, 1, succeeded()).await;
        assert_eq!(read(&subscription).await, Some(succeeded()));
    }
    let server = answer(&mut socket, unsubscribe, json!(true));
    let (unsubscribed, _) = tokio::join!(subscription.unsubscribe(), server);
    assert!(unsubscribed.unwrap());
}

/// Each of these subscriptions would wait for ever without the only result.
#[tokio::test]
async fn a_result_may_come_before_an_answer() {
    let (listener, client) = start().await;
    let subscribe = || {
        let subscriptions = &client.solana.subscriptions;
        subscriptions.signature_subscribe("signature", None)
    };
    let mut socket = None;
    let mut ended = Vec::new();
    // The node may use the identifier again after the first result.
    for results in [1, 2] {
        let server = async {
            let mut socket = match socket.take() {
                Some(socket) => socket,
                None => accept(&listener).await,
            };
            answer(&mut socket, "signatureSubscribe", json!(1)).await;
            let requests = [request(&mut socket).await, request(&mut socket).await];
            for _ in 0..results {
                notify(&mut socket, 1, succeeded()).await;
            }
            for request in requests {
                let answer = json!({"jsonrpc": "2.0", "id": request["id"], "result": 1});
                send(&mut socket, answer).await;
            }
            socket
        };
        let equal = async {
            let open = subscribe().await;
            let (second, third) = tokio::join!(subscribe(), subscribe());
            [open, second, third]
        };
        let (open_socket, equal) = tokio::join!(server, equal);
        socket = Some(open_socket);
        for subscription in equal {
            let subscription = subscription.unwrap();
            assert_eq!(read(&subscription).await, Some(succeeded()));
            assert_eq!(read(&subscription).await, None);
            ended.push(subscription);
        }
    }
    for subscription in ended {
        assert_eq!(read(&subscription).await, None);
    }
}

/// The node sends the result once, and the raw subscription stays open after it.
#[tokio::test]
async fn a_raw_subscription_does_not_take_the_result_from_a_named_one_that_starts() {
    let (listener, client) = start().await;
    let server = async {
        let mut socket = accept(&listener).await;
        answer(&mut socket, "signatureSubscribe", json!(1)).await;
        let request = request(&mut socket).await;
        notify(&mut socket, 1, succeeded()).await;
        let answer = json!({"jsonrpc": "2.0", "id": request["id"], "result": 1});
        send(&mut socket, answer).await;
        socket
    };
    let equal = async {
        let subscriptions = &client.solana.subscriptions;
        let (method, params) = ("signatureSubscribe", json!(["signature"]));
        let raw = subscriptions.raw_subscribe(method, params, "signatureUnsubscribe");
        let raw = raw.await.unwrap();
        let named = subscriptions.signature_subscribe("signature", None).await;
        (raw, named.unwrap())
    };
    let (_socket, (raw, named)) = tokio::join!(server, equal);
    assert_eq!(read(&raw).await, Some(succeeded()));
    assert_eq!(read(&named).await, Some(succeeded()));
    assert_eq!(read(&named).await, None);
}

#[tokio::test]
async fn a_result_may_come_before_the_answer_to_unsubscribe() {
    // The node has ended the subscription, so it does not know it any more.
    let error = json!({"code": -32602, "message": "Invalid subscription id."});
    for (key, value) in [("error", error), ("result", json!(false))] {
        let (listener, client) = start().await;
        let server = async {
            let mut socket = accept(&listener).await;
            answer(&mut socket, "signatureSubscribe", json!(1)).await;
            let request = request(&mut socket).await;
            assert_eq!(request["method"], "signatureUnsubscribe");
            notify(&mut socket, 1, succeeded()).await;
            let answer = json!({"jsonrpc": "2.0", "id": request["id"], key: value});
            send(&mut socket, answer).await;
            socket
        };
        let program = async {
            let subscriptions = &client.solana.subscriptions;
            let subscription = subscriptions.signature_subscribe("signature", None).await;
            let subscription = subscription.unwrap();
            assert!(subscription.unsubscribe().await.unwrap());
            assert_eq!(read(&subscription).await, Some(succeeded()));
            assert_eq!(read(&subscription).await, None);
        };
        tokio::join!(server, program);
    }
}

#[test]
fn a_transaction_succeeded_only_if_the_node_says_so() {
    let result = |value| serde_json::from_value::<SolanaSignatureResult>(value);
    let received = result(json!("receivedSignature")).unwrap();
    assert_eq!(received, SolanaSignatureResult::Received);
    let succeeded = result(json!({"err": null})).unwrap();
    assert_eq!(succeeded, SolanaSignatureResult::Processed { err: None });
    let err = json!({"InstructionError": [2, {"Custom": 6001}]});
    let failed = result(json!({"err": err})).unwrap();
    assert_eq!(failed, SolanaSignatureResult::Processed { err: Some(err) });

    assert!(result(json!({})).is_err());
    assert!(result(json!("another text")).is_err());
    let logs = json!({"signature": "signature", "logs": []});
    assert!(SolanaTransactionLogs::deserialize(&logs).is_err());
}
