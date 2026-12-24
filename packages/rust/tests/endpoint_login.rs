//! The user name and the password of an endpoint URL are sent to it, over HTTP and when a
//! WebSocket opens, and are never shown.

#[path = "support/socket.rs"]
#[allow(dead_code)]
mod socket;

use erpc_sdk::{
    ErpcClient, ErpcClientConfig, ErpcCloudClientConfig, ErpcError, Result, RpcEndpointConfig,
};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio_tungstenite::{accept_hdr_async, tungstenite::handshake::server};
use wiremock::{Mock, MockServer, Request, ResponseTemplate, matchers::header};

use socket::{request, send, slots};

/// `alice` and `p@ss/w0rd`.
const LOGIN: &str = "al%69ce:p%40ss%2Fw0r%64";
const HEADER: &str = "Basic YWxpY2U6cEBzcy93MHJk";
/// What an endpoint may say of them: the header that has both, and each of the two, also as
/// in the URL.
const WORDS: &str = "Basic YWxpY2U6cEBzcy93MHJk, alice, p@ss/w0rd, al%69ce, p%40ss%2Fw0r%64";
const HIDDEN: &str = "[REDACTED], [REDACTED], [REDACTED], [REDACTED], [REDACTED]";

fn refusal(request: &Value) -> Value {
    let error = json!({"code": -1, "message": WORDS, "data": {WORDS: WORDS}});
    json!({"jsonrpc": "2.0", "id": request["id"], "error": error})
}

#[track_caller]
fn assert_hidden<T: std::fmt::Debug>(refused: Result<T>) {
    match refused {
        Err(ErpcError::JsonRpc { message, data, .. }) => {
            assert_eq!(message, HIDDEN);
            assert_eq!(data, Some(json!({HIDDEN: HIDDEN})));
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn the_login_of_a_url_is_sent_and_not_shown() {
    let http = MockServer::start().await;
    Mock::given(header("authorization", HEADER))
        .respond_with(|request: &Request| {
            ResponseTemplate::new(200).set_body_json(refusal(&request.body_json().unwrap()))
        })
        .mount(&http)
        .await;
    let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = websocket.local_addr().unwrap();
    let config = ErpcClientConfig::new("key")
        .with_avalanche_endpoint(format!("http://{LOGIN}@{}/tenant", http.address()))
        .with_endpoint(format!("http://{LOGIN}@{address}/tenant"));
    let client = ErpcClient::new(config.clone()).unwrap();

    assert_hidden(client.avalanche.rpc.eth_chain_id().send().await);
    let server = async {
        let (stream, _) = websocket.accept().await.unwrap();
        let check = |request: &server::Request, response| {
            let sent = request.headers().get_all("authorization");
            assert_eq!(sent.iter().collect::<Vec<_>>(), [HEADER]);
            Ok(response)
        };
        let mut socket = accept_hdr_async(stream, check).await.unwrap();
        let refusal = refusal(&request(&mut socket).await);
        send(&mut socket, refusal).await;
    };
    assert_hidden(tokio::join!(server, slots(&client)).1.map(|_| ()));

    assert_eq!(
        client.avalanche.rpc.endpoint(),
        format!("http://{}/tenant/ava", http.address())
    );
    assert_eq!(
        client.solana.subscriptions.endpoint(),
        format!("ws://{address}/tenant/")
    );
    // The last URL has no scheme, so that its user name is read as one.
    let without_scheme = RpcEndpointConfig::new("alice:w0rd@node.example/");
    let cloud = ErpcCloudClientConfig::new("key").with_endpoint(config.endpoint.as_str());
    let printed = format!("{config:?} {cloud:?} {without_scheme:?}");
    for hidden in ["alice", "al%69ce", "w0r"] {
        assert!(!printed.contains(hidden), "{printed}");
    }
}

/// Over a WebSocket, this is the only header of the caller, and it is sent only in place of
/// the login.
#[tokio::test]
async fn the_authorization_of_the_caller_replaces_the_login() {
    let own = "Bearer own-token";
    for (login, sent) in [(LOGIN, vec![own]), ("", vec![])] {
        let http = MockServer::start().await;
        Mock::given(header("authorization", own))
            .respond_with(ResponseTemplate::new(418))
            .mount(&http)
            .await;
        let websocket = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = websocket.local_addr().unwrap();
        let config = ErpcClientConfig::new("key")
            .with_avalanche_endpoint(format!("http://{login}@{}", http.address()))
            .with_endpoint(format!("http://{login}@{address}"))
            .with_header("authorization", own)
            .with_header("x-note", "own");
        let client = ErpcClient::new(config).unwrap();

        let refused = client.avalanche.rpc.eth_chain_id().send().await;
        let refused = refused.unwrap_err();
        assert!(
            matches!(refused, ErpcError::Http { status: 418, .. }),
            "{refused:?}"
        );
        let server = async {
            let (stream, _) = websocket.accept().await.unwrap();
            let check = |request: &server::Request, response| {
                let values = |name| request.headers().get_all(name).iter().collect::<Vec<_>>();
                assert_eq!(values("authorization"), sent);
                assert!(values("x-note").is_empty());
                Ok(response)
            };
            let mut socket = accept_hdr_async(stream, check).await.unwrap();
            let id = request(&mut socket).await["id"].take();
            let error = json!({"code": -1, "message": format!("no {}", sent.join(""))});
            send(&mut socket, json!({"id": id, "error": error})).await;
        };
        let (refused, ()) = tokio::join!(slots(&client), server);
        let refused = refused.err().unwrap().to_string();
        assert!(refused.contains("no ") && !refused.contains("own-token"));
    }
}
