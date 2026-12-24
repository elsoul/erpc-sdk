//! The time limit that a program sets reaches every service of a client.

use std::{net::TcpListener, time::Duration};

use erpc_sdk::{
    ErpcClient, ErpcClientConfig, ErpcCloudClient, ErpcCloudClientConfig, ErpcError,
    MonthlyApiKeyUsageParams, RpcEndpointConfig,
};
use futures_util::future::join_all;
use serde_json::Value;
use tokio_tungstenite::accept_async;

/// How one call to each chain, and one subscription, end.
async fn chain_errors(client: &ErpcClient) -> Vec<(&'static str, Option<ErpcError>)> {
    macro_rules! evm {
        ($($chain:ident),+) => {
            vec![$((stringify!($chain), client.$chain.rpc.eth_chain_id().send().await.err())),+]
        };
    }
    let mut errors = evm![
        ethereum,
        avalanche,
        base,
        arbitrum,
        polygon,
        bsc,
        optimism,
        kaia,
        soneium,
        monad,
        hyperliquid,
        arc,
        robinhood,
        tron
    ];
    let wallet = client.tron.wallet().get_now_block(None).unwrap();
    let solana = client
        .solana
        .subscriptions
        .account_subscribe("address", None);
    let ethereum = client.ethereum.subscriptions.subscribe("newHeads", vec![]);
    let avalanche = client.avalanche.subscriptions.subscribe("newHeads", vec![]);
    let base = client.base.subscriptions().subscribe("newHeads", vec![]);
    errors.extend([
        ("solana", client.solana.rpc.get_health().send().await.err()),
        (
            "bitcoin",
            client.bitcoin.rpc.get_block_count().send().await.err(),
        ),
        ("near", client.near.rpc.status().send().await.err()),
        ("sui", client.sui.grpc.get_service_info().send().await.err()),
        ("TRON wallet", wallet.send().await.err()),
        ("Solana WebSocket", solana.await.err()),
        ("Ethereum WebSocket", ethereum.await.err()),
        ("Avalanche WebSocket", avalanche.await.err()),
        ("Base WebSocket", base.await.err()),
    ]);
    errors
}

#[tokio::test]
async fn each_request_may_take_the_time_limit_of_the_client() {
    let silent = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = silent.local_addr().unwrap();
    let url = format!("http://{address}");
    let url = url.as_str();
    let node = || RpcEndpointConfig::new(url).with_websocket_url(format!("ws://{address}"));
    let limit = Duration::from_millis(30);
    let hosted = ErpcClientConfig::new("test-secret")
        .with_endpoint(url)
        .with_account_endpoint(url)
        .with_arbitrum_endpoint(url)
        .with_arc_endpoint(url)
        .with_avalanche_endpoint(url)
        .with_base_endpoint(url)
        .with_bsc_endpoint(url)
        .with_hyperliquid_endpoint(url)
        .with_kaia_endpoint(url)
        .with_monad_endpoint(url)
        .with_near_endpoint(url)
        .with_optimism_endpoint(url)
        .with_polygon_endpoint(url)
        .with_robinhood_endpoint(url)
        .with_soneium_endpoint(url)
        .with_sui_endpoint(url)
        .with_tron_endpoint(url)
        .with_user_endpoint(url)
        .with_timeout(limit);
    let own_nodes = ErpcClientConfig::for_rpc()
        .with_arbitrum_rpc(url)
        .with_arc_rpc(url)
        .with_avalanche_c_rpc(node())
        .with_base_rpc(node())
        .with_bitcoin_rpc(url)
        .with_bsc_rpc(url)
        .with_ethereum_rpc(node())
        .with_hyperliquid_rpc(url)
        .with_kaia_rpc(url)
        .with_monad_rpc(url)
        .with_near_rpc(url)
        .with_optimism_rpc(url)
        .with_polygon_rpc(url)
        .with_robinhood_rpc(url)
        .with_solana_rpc(node())
        .with_soneium_rpc(url)
        .with_sui_grpc_web(url)
        .with_tron_http(url)
        .with_tron_rpc(url)
        .with_timeout(limit);
    let hosted = ErpcClient::new(hosted).unwrap();
    let own_nodes = ErpcClient::new(own_nodes).unwrap();
    let mut errors = Box::pin(chain_errors(&hosted)).await;
    errors.extend(Box::pin(chain_errors(&own_nodes)).await);
    let cloud = ErpcCloudClientConfig::new("test-secret")
        .with_endpoint(url)
        .with_timeout(limit);
    let cloud = ErpcCloudClient::new(cloud).unwrap();
    let month = MonthlyApiKeyUsageParams::default;
    let index = &hosted.avalanche.index.x_chain_blocks;
    let index = index.raw::<Value>("index.getLastAccepted", None);
    errors.extend([
        ("index", index.send().await.err()),
        ("account", hosted.account.get_token_balance().await.err()),
        (
            "usage",
            hosted.usage.get_monthly_api_key_usage(month()).await.err(),
        ),
        ("cloud", cloud.credit.get().await.err()),
    ]);
    for (name, error) in errors {
        assert!(
            matches!(error, Some(ErpcError::Timeout { timeout_ms: 30 })),
            "{name}: {error:?}"
        );
    }
}

#[tokio::test]
async fn a_subscription_without_an_answer_may_take_the_time_limit_of_the_client() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let node = RpcEndpointConfig::new(format!("http://{address}"))
        .with_websocket_url(format!("ws://{address}"));
    let config = ErpcClientConfig::for_rpc()
        .with_ethereum_rpc(node)
        .with_timeout(Duration::from_millis(500));
    let client = ErpcClient::new(config).unwrap();
    let server = async {
        let socket = accept_async(listener.accept().await.unwrap().0).await;
        std::future::pending::<()>().await;
        drop(socket);
    };
    let error = tokio::select! {
        result = client.ethereum.subscriptions.subscribe("newHeads", vec![]) => result.err(),
        () = server => None,
    };
    assert!(
        matches!(error, Some(ErpcError::Timeout { timeout_ms: 500 })),
        "{error:?}"
    );
}

/// Only one of them at a time opens a connection.
#[tokio::test]
async fn calls_that_wait_for_a_connection_together_have_the_same_time_limit() {
    let silent = TcpListener::bind("127.0.0.1:0").unwrap();
    let config = ErpcClientConfig::new("test-secret")
        .with_endpoint(format!("http://{}", silent.local_addr().unwrap()))
        .with_timeout(Duration::from_secs(1));
    let client = ErpcClient::new(config).unwrap();
    let calls = join_all((0..4).map(|_| client.solana.subscriptions.slot_subscribe()));
    let ended = tokio::time::timeout(Duration::from_millis(1500), calls).await;
    for call in ended.expect("each call waited for the one before") {
        let error = call.err();
        assert!(
            matches!(error, Some(ErpcError::Timeout { timeout_ms: 1000 })),
            "{error:?}"
        );
    }
}
