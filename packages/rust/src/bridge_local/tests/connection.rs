//! The connections that the node calls of a local build use.

use std::sync::{Arc, Mutex};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

use super::{fixture, normalized_quote};
use crate::{
    RpcEndpointConfig,
    bridge::{MayanSwiftV2BridgeClient, MayanSwiftV2BridgeConfig, MayanSwiftV2LocalBuildConfig},
    bridge_local::{
        evidence::fetch_source_rpc, route::local_route, types::MayanSwiftV2LocalSourceSwapPlan,
    },
};

/// How many calls arrived on each connection.
type Calls = Arc<Mutex<Vec<usize>>>;

/// Answers the calls that arrive on one connection, as an Ethereum node does.
async fn answer(mut stream: TcpStream, calls: Calls, connection: usize) {
    let mut request = Vec::new();
    while stream
        .read_buf(&mut request)
        .await
        .is_ok_and(|read| read > 0)
    {
        // The body of a call ends with this byte, and nothing before it does.
        if !request.ends_with(b"}") {
            continue;
        }
        calls.lock().expect("calls")[connection] += 1;
        let asks_chain = request.windows(11).any(|text| text == b"eth_chainId");
        let result = if asks_chain { "0x1" } else { "0x60" };
        let body = format!("{{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":\"{result}\"}}");
        let head = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n", body.len());
        let _ = stream.write_all(format!("{head}{body}").as_bytes()).await;
        request.clear();
    }
}

#[tokio::test]
async fn the_node_calls_of_one_local_build_share_a_connection() {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("node listener");
    let url = format!("http://{}", listener.local_addr().expect("node address"));
    let calls = Calls::default();
    let counted = Arc::clone(&calls);
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let connection = {
                let mut calls = counted.lock().expect("calls");
                calls.push(0);
                calls.len() - 1
            };
            tokio::spawn(answer(stream, Arc::clone(&counted), connection));
        }
    });

    let local_build =
        MayanSwiftV2LocalBuildConfig::new().with_ethereum_rpc(RpcEndpointConfig::new(url));
    let config = MayanSwiftV2BridgeConfig::new().with_local_build(local_build);
    let client = MayanSwiftV2BridgeClient::new(config).expect("bridge client");
    let facts = local_route(&normalized_quote(&fixture(), 2)).expect("route from Ethereum");
    let no_swap = MayanSwiftV2LocalSourceSwapPlan::None {};
    for _ in 0..2 {
        fetch_source_rpc(&client, &facts, &no_swap, None)
            .await
            .expect("node evidence");
    }
    // The client may also open a connection that it does not use in the end.
    let mut used = calls.lock().expect("calls").clone();
    used.retain(|calls| *calls > 0);
    assert_eq!(used, [3, 3]);
}
