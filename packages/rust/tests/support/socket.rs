use std::{future::Future, time::Duration};

use erpc_sdk::{ErpcClient, ErpcClientConfig, ErpcError, Result, RpcSubscription};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::{WebSocketStream, accept_async, tungstenite::Message};

pub type Socket = WebSocketStream<TcpStream>;

/// Fails the test when something that has to happen now does not happen.
pub async fn soon<T>(operation: impl Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(10), operation)
        .await
        .expect("this has to end without waiting for the other side")
}

/// The server of a test, and a client that connects to it.
pub async fn start() -> (TcpListener, ErpcClient) {
    start_with_timeout(Duration::from_secs(30)).await
}

pub async fn start_with_timeout(timeout: Duration) -> (TcpListener, ErpcClient) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let config = ErpcClientConfig::new("key")
        .with_endpoint(endpoint)
        .with_timeout(timeout);
    (listener, ErpcClient::new(config).unwrap())
}

pub async fn accept(listener: &TcpListener) -> Socket {
    let (stream, _) = soon(listener.accept()).await.unwrap();
    // What the server sends arrives at once, and does not wait to be sent with more.
    stream.set_nodelay(true).unwrap();
    accept_async(stream).await.unwrap()
}

pub async fn send(socket: &mut Socket, message: Value) {
    let text = message.to_string();
    socket.send(Message::Text(text.into())).await.unwrap();
}

pub async fn notify(socket: &mut Socket, id: u64, result: Value) {
    let params = json!({"subscription": id, "result": result});
    let message = json!({"jsonrpc": "2.0", "method": "slotNotification", "params": params});
    send(socket, message).await;
}

/// Reads one request of the client.
pub async fn request(socket: &mut Socket) -> Value {
    let message = soon(socket.next()).await.unwrap().unwrap();
    let request: Value = serde_json::from_str(message.to_text().unwrap()).unwrap();
    assert_eq!(request["jsonrpc"], "2.0");
    request
}

/// Reads one request, which has to have this method, and answers it. Returns its parameters.
pub async fn answer(socket: &mut Socket, method: &str, result: Value) -> Value {
    let mut request = request(socket).await;
    assert_eq!(request["method"], method);
    let message = json!({"jsonrpc": "2.0", "id": request["id"], "result": result});
    send(socket, message).await;
    request["params"].take()
}

pub async fn slots(client: &ErpcClient) -> Result<RpcSubscription> {
    client.solana.subscriptions.slot_subscribe().await
}

/// Subscribes on a new connection, whose server names the subscription `id`.
pub async fn subscribe(
    listener: &TcpListener,
    client: &ErpcClient,
    id: u64,
) -> (Socket, RpcSubscription) {
    let server = async {
        let mut socket = accept(listener).await;
        answer(&mut socket, "slotSubscribe", json!(id)).await;
        socket
    };
    let (socket, subscription) = tokio::join!(server, slots(client));
    (socket, subscription.unwrap())
}

pub async fn next(subscription: &RpcSubscription) -> Result<Value> {
    soon(subscription.next()).await
}

pub const ENDED: &str = "ERPC WebSocket notification stream closed";

#[track_caller]
pub fn assert_transport<T: std::fmt::Debug>(result: Result<T>, message: &str) {
    let error = result.unwrap_err();
    assert!(
        matches!(&error, ErpcError::Transport(text) if text == message),
        "{error:?}"
    );
}

/// The program has ended the subscription, so its end is not a failure.
pub async fn assert_finished(subscription: &RpcSubscription) {
    for _ in 0..2 {
        let end = soon(subscription.try_next::<Value>()).await;
        assert_eq!(end.unwrap(), None);
        assert_transport(next(subscription).await, ENDED);
    }
}

pub async fn assert_lost(subscription: &RpcSubscription) {
    for _ in 0..2 {
        assert_transport(soon(subscription.try_next::<Value>()).await, ENDED);
        let error = next(subscription).await.unwrap_err();
        // A program that goes on after missed notifications has to stop here.
        assert_eq!(error.missed_notifications(), None);
        assert_transport(Err::<(), _>(error), ENDED);
    }
}
