//! The connections and the headers of the node calls of a local build.

use std::time::Duration;

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};
use wiremock::MockServer;

use super::{fixture, normalized_quote};
use crate::{
    RpcEndpointConfig,
    bridge::{MayanSwiftV2BridgeClient, MayanSwiftV2BridgeConfig, MayanSwiftV2LocalBuildConfig},
    bridge_local::{
        evidence::fetch_source_rpc, evidence_rpc::fetch_rpc_result, route::local_route,
        types::MayanSwiftV2LocalSourceSwapPlan,
    },
};

/// Answers one call as an Ethereum node does. It closes the connection without saying so,
/// when the next call may be on its way already.
async fn answer(mut stream: TcpStream) {
    let mut request = Vec::new();
    // The body of a call ends with this byte, and nothing before it does.
    while !request.ends_with(b"}") {
        if !stream
            .read_buf(&mut request)
            .await
            .is_ok_and(|read| read > 0)
        {
            return;
        }
    }
    let asks_chain = request.windows(11).any(|text| text == b"eth_chainId");
    let result = if asks_chain { "0x1" } else { "0x60" };
    let body = format!("{{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":\"{result}\"}}");
    let head = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n", body.len());
    let _ = stream.write_all(format!("{head}{body}").as_bytes()).await;
    let _ = stream.read_u8().await;
}

#[tokio::test]
async fn a_node_may_close_the_connection_after_each_answer() {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("node listener");
    let url = format!("http://{}", listener.local_addr().expect("node address"));
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(answer(stream));
        }
    });

    let local_build =
        MayanSwiftV2LocalBuildConfig::new().with_ethereum_rpc(RpcEndpointConfig::new(url));
    let config = MayanSwiftV2BridgeConfig::new().with_local_build(local_build);
    let client = MayanSwiftV2BridgeClient::new(config).expect("bridge client");
    let facts = local_route(&normalized_quote(&fixture(), 2)).expect("route from Ethereum");
    let no_swap = MayanSwiftV2LocalSourceSwapPlan::None {};
    fetch_source_rpc(&client, &facts, &no_swap, "", 0, true, None)
        .await
        .expect("the answers of three calls");
}

#[tokio::test]
async fn the_node_gets_one_header_of_each_name() {
    // It answers every call with HTTP 404.
    let node = MockServer::start().await;
    let endpoint = RpcEndpointConfig::new(node.uri())
        .with_header("ACCEPT", "text/html")
        .with_header("Content-Type", "text/html")
        .with_header("X-Note", "first")
        .with_header("x-note", "last");
    let (http, limit) = (reqwest::Client::new(), Duration::from_secs(10));
    fetch_rpc_result(&http, &endpoint, "eth_chainId", "[]", limit, None)
        .await
        .expect_err("HTTP 404");
    let requests = node.received_requests().await.expect("requests");
    for (name, value) in [
        ("accept", "application/json"),
        ("content-type", "application/json"),
        ("x-note", "last"),
    ] {
        let sent: Vec<_> = requests[0].headers.get_all(name).iter().collect();
        assert_eq!(sent, [value], "{name}");
    }
}
