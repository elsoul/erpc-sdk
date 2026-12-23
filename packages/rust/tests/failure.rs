//! What an error says about a connection that failed.

use erpc_sdk::{
    ErpcClient, ErpcClientConfig, ErpcError, MonthlyApiKeyUsageParams, RpcEndpointConfig,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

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

/// Answers each request with the same bytes and closes the connection.
async fn serve(answer: &'static str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut connection, _)) = listener.accept().await {
            let _ = connection.read(&mut [0; 4096]).await;
            let _ = connection.write_all(answer.as_bytes()).await;
            let _ = connection.shutdown().await;
            tokio::io::copy(&mut connection, &mut tokio::io::sink())
                .await
                .ok();
        }
    });
    url
}

#[tokio::test]
async fn a_connection_that_is_cut_inside_an_answer_is_named() {
    let url = serve(
        "HTTP/1.1 200 OK\r\nContent-Type: application/grpc-web+proto\r\nContent-Length: 100\r\n\r\n{",
    )
    .await;
    let client = ErpcClient::new(
        ErpcClientConfig::new("key")
            .with_user_endpoint(&url)
            .with_sui_endpoint(&url),
    )
    .unwrap();
    let closed = "the connection was closed before the answer was complete";
    assert_eq!(
        message(&url).await,
        format!("Unable to read ERPC response: {closed}")
    );
    let rest = client
        .usage
        .get_monthly_api_key_usage(MonthlyApiKeyUsageParams::default());
    assert_eq!(
        rest.await.unwrap_err().to_string(),
        format!("Unable to read ERPC response: {closed}")
    );
    let sui = client.sui.grpc.get_service_info().send().await;
    assert_eq!(
        sui.unwrap_err().to_string(),
        format!("Unable to read Sui gRPC-Web response: {closed}")
    );
}

#[tokio::test]
async fn an_answer_that_cannot_be_decoded_is_not_a_tls_failure() {
    let url =
        serve("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nfffffffffffffffff\r\n").await;
    assert_eq!(message(&url).await, "Unable to read ERPC response");
}
