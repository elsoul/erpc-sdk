//! What an error says about a connection that failed.

use erpc_sdk::{ErpcClient, ErpcClientConfig, ErpcError, RpcEndpointConfig};
use tokio::{io::AsyncWriteExt, net::TcpListener};

async fn message(url: &str) -> String {
    let client =
        ErpcClient::new(ErpcClientConfig::for_rpc().with_ethereum_rpc(RpcEndpointConfig::new(url)))
            .unwrap();
    match client.ethereum.rpc.eth_block_number().send().await {
        Err(ErpcError::Transport(message)) => message,
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_failed_connection_is_named_without_the_request_url() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let url = format!("http://{address}/path-secret");
    let server = tokio::spawn(async move {
        let (connection, _) = listener.accept().await.unwrap();
        drop(connection);
        let (mut connection, _) = listener.accept().await.unwrap();
        connection
            .write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n")
            .await
            .unwrap();
        // Reads until the client leaves, so that it sees the answer first.
        tokio::io::copy(&mut connection, &mut tokio::io::sink())
            .await
            .ok();
    });
    assert_eq!(
        message(&url).await,
        "Unable to reach ERPC: the connection was closed before the answer was complete"
    );
    assert_eq!(
        message(&format!("https://{address}/path-secret")).await,
        "Unable to reach ERPC: the TLS connection failed"
    );
    server.await.unwrap();
    assert_eq!(
        message(&url).await,
        "Unable to reach ERPC: the connection was refused"
    );
    // The name `invalid` never resolves (RFC 6761).
    assert_eq!(
        message("http://node.invalid/path-secret").await,
        "Unable to reach ERPC: the host name was not found"
    );
}
