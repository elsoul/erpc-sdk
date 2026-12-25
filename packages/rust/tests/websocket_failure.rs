//! What an error says about a WebSocket that could not connect, or that the server has closed.

#[path = "support/socket.rs"]
#[allow(dead_code)]
mod socket;

use erpc_sdk::{ErpcClient, ErpcClientConfig, ErpcError, RpcEndpointConfig};
use futures_util::SinkExt;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};
use tokio_tungstenite::tungstenite::{Message, protocol::CloseFrame};

use socket::{accept, answer, assert_transport, next, request, soon, subscribe};

const KEY: &str = "erpc-test-credential";

/// A client that connects to ERPC with an RPC key.
fn hosted(address: &str) -> ErpcClient {
    let config = ErpcClientConfig::new(KEY).with_endpoint(format!("http://{address}"));
    ErpcClient::new(config).unwrap()
}

/// A client that connects to a node of the caller.
fn own(websocket_url: &str) -> ErpcClient {
    let node = RpcEndpointConfig::new("http://127.0.0.1/").with_websocket_url(websocket_url);
    ErpcClient::new(ErpcClientConfig::for_rpc().with_solana_rpc(node)).unwrap()
}

/// What follows the text that every failure to connect has, and the HTTP status.
async fn refusal(client: ErpcClient) -> (String, Option<u16>) {
    let error = soon(client.solana.subscriptions.slot_subscribe()).await;
    let error = error.err().expect("this has to fail");
    let ErpcError::Transport(message) = &error else {
        panic!("{error:?}");
    };
    let reason = message.strip_prefix("Unable to connect to ERPC WebSocket");
    (reason.expect(message).to_owned(), error.http_status())
}

/// The same for an endpoint that did not answer with an HTTP status.
async fn reason(client: ErpcClient) -> String {
    let (reason, status) = refusal(client).await;
    assert_eq!(status, None);
    reason
}

/// Gives each connection the same answer, and closes it.
async fn serve(answer: String) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move {
        while let Ok((mut connection, _)) = listener.accept().await {
            let _ = connection.read(&mut [0; 4096]).await;
            let _ = connection.write_all(answer.as_bytes()).await;
            let _ = connection.shutdown().await;
        }
    });
    address
}

#[tokio::test]
async fn a_refusal_gives_its_http_status() {
    for (status, hosted_reason, own_reason) in [
        (401, ": HTTP 401; check the RPC key", ": HTTP 401"),
        (403, ": HTTP 403", ": HTTP 403"),
        (200, ": HTTP 200", ": HTTP 200"),
    ] {
        let body = format!("{KEY} is not a key");
        let length = body.len();
        let head = format!("HTTP/1.1 {status} {KEY}\r\ncontent-length: {length}\r\n\r\n");
        let address = serve(head + &body).await;
        let hosted = refusal(hosted(&address)).await;
        assert_eq!(hosted, (hosted_reason.to_owned(), Some(status)));
        let own = refusal(own(&format!("ws://{address}/{KEY}"))).await;
        assert_eq!(own, (own_reason.to_owned(), Some(status)));
    }
}

#[tokio::test]
async fn a_connection_without_an_answer_gives_the_reason() {
    let closed = ": the connection was closed before the answer was complete";
    for cut in ["", "HTTP/1.1 4"] {
        let address = serve(cut.to_owned()).await;
        assert_eq!(reason(hosted(&address)).await, closed);
    }
    let address = serve("HTTP/1.1 400 Bad Request\r\n\r\n".to_owned()).await;
    let url = format!("wss://{address}/{KEY}");
    assert_eq!(reason(own(&url)).await, ": the TLS connection failed");

    let nobody = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = nobody.local_addr().unwrap().to_string();
    drop(nobody);
    let refused = ": the connection was refused";
    assert_eq!(reason(hosted(&address)).await, refused);
    // The name `invalid` never resolves (RFC 6761).
    let url = format!("ws://node.invalid/{KEY}");
    let unknown = ": the host name was not found";
    assert_eq!(reason(own(&url)).await, unknown);
}

#[tokio::test]
async fn another_failure_does_not_guess_a_reason() {
    for answer in [
        "HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: upgrade\r\n\r\n",
        "not HTTP\r\n\r\n",
    ] {
        let address = serve(answer.to_owned()).await;
        assert_eq!(reason(hosted(&address)).await, "");
    }
}

#[tokio::test]
async fn a_host_name_tries_each_of_its_addresses() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let client = own(&format!("ws://localhost:{port}"));
    let server = async {
        let mut socket = accept(&listener).await;
        answer(&mut socket, "slotSubscribe", json!(1)).await;
    };
    let (subscription, ()) = tokio::join!(client.solana.subscriptions.slot_subscribe(), server);
    subscription.unwrap();
}

/// Ends a connection with this last message, or without one. Returns the error of a call that
/// waits for its answer, and what its subscription returns from then on.
async fn errors_after(last: Option<Message>) -> [ErpcError; 3] {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = hosted(&listener.local_addr().unwrap().to_string());
    let (mut socket, subscription) = subscribe(&listener, &client, 1).await;
    let subscriptions = &client.solana.subscriptions;
    let call = soon(subscriptions.raw::<Value>("getSlot", json!([])));
    let server = async {
        request(&mut socket).await;
        if let Some(last) = last {
            socket.send(last).await.unwrap();
        }
        drop(socket);
    };
    let (call, ()) = tokio::join!(call, server);
    let end = soon(subscription.try_next::<Value>()).await;
    let next = next(&subscription).await;
    [call.unwrap_err(), end.unwrap_err(), next.unwrap_err()]
}

#[tokio::test]
async fn an_error_says_why_the_server_has_closed_the_connection() {
    let close = |code: u16, reason: &str| {
        let (code, reason) = (code.into(), reason.into());
        Some(Message::Close(Some(CloseFrame { code, reason })))
    };
    let reason = format!("Tokens used up:\n add some at https://erpc.example/?key={KEY}");
    let shown = " with code 1008: Tokens used up: add some at https://erpc.example/?key=[REDACTED]";
    // Other errors have a number after these words.
    let words = "HTTP 500, ERPC WebSocket subscription missed 2";
    for (last, code, text) in [
        (close(1008, &reason), Some(1008), shown.to_owned()),
        (
            close(1011, words),
            Some(1011),
            format!(" with code 1011: {words}"),
        ),
        (close(1013, ""), Some(1013), " with code 1013".to_owned()),
        (Some(Message::Close(None)), None, String::new()),
        (None, None, String::new()),
    ] {
        let ended = ["connection", "notification stream", "notification stream"];
        for (error, what) in errors_after(last).await.into_iter().zip(ended) {
            assert_eq!(error.close_code(), code);
            assert_eq!(
                (error.http_status(), error.missed_notifications()),
                (None, None)
            );
            assert_transport(
                Err::<(), _>(error),
                &format!("ERPC WebSocket {what} closed{text}"),
            );
        }
    }
}
