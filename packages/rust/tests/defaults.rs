//! What applies when a program leaves an option out. The record of the public
//! API does not show these values. All languages share the table of them.

use std::time::Duration;

use erpc_sdk::{
    ErpcClient, ErpcClientConfig, ErpcCloudClient, ErpcCloudClientConfig, ErpcError,
    MayanSwiftV2BridgeConfig, MayanSwiftV2LocalBuildConfig, MonthlyApiKeyUsageParams, RpcBatchCall,
};
use serde_json::{Value, json};
use wiremock::{Mock, MockServer, Request, ResponseTemplate, matchers::method};

fn defaults() -> Value {
    serde_json::from_str(include_str!(
        "../../../registry/fixtures/default-values.json"
    ))
    .unwrap()
}

fn timeout(defaults: &Value) -> Duration {
    Duration::from_secs(defaults["timeoutSeconds"].as_u64().unwrap())
}

#[test]
fn each_service_is_asked_at_its_documented_address_and_for_the_documented_time() {
    let defaults = defaults();
    let config = ErpcClientConfig::new("test-secret");
    let cloud = ErpcCloudClientConfig::new("test-secret");
    assert_eq!(config.timeout, timeout(&defaults));
    assert_eq!(cloud.timeout, timeout(&defaults));

    let client = ErpcClient::new(config.clone()).unwrap();
    let index = &client.avalanche.index;
    let source_swap = MayanSwiftV2LocalBuildConfig::new().source_swap_endpoint;
    // Some addresses are the base of the documented one: the path of the call follows.
    for (name, address, path) in [
        ("solana", client.solana.rpc.endpoint(), ""),
        ("ethereum", client.ethereum.rpc.endpoint(), ""),
        ("bitcoin", config.endpoint, "/bitcoin"),
        (
            "avalanche",
            client.avalanche.rpc.endpoint(),
            "/ext/bc/C/rpc",
        ),
        ("avalancheCChainBlocks", index.c_chain_blocks.endpoint(), ""),
        ("avalanchePChainBlocks", index.p_chain_blocks.endpoint(), ""),
        ("avalancheXChainBlocks", index.x_chain_blocks.endpoint(), ""),
        (
            "avalancheXChainTransactions",
            index.x_chain_transactions.endpoint(),
            "",
        ),
        ("base", client.base.rpc.endpoint(), ""),
        ("arbitrum", client.arbitrum.rpc.endpoint(), ""),
        ("polygon", client.polygon.rpc.endpoint(), ""),
        ("bsc", client.bsc.rpc.endpoint(), ""),
        ("optimism", client.optimism.rpc.endpoint(), ""),
        ("kaia", client.kaia.rpc.endpoint(), ""),
        ("soneium", client.soneium.rpc.endpoint(), ""),
        ("monad", client.monad.rpc.endpoint(), ""),
        ("hyperliquid", client.hyperliquid.rpc.endpoint(), ""),
        ("arc", client.arc.rpc.endpoint(), ""),
        ("robinhood", client.robinhood.rpc.endpoint(), ""),
        ("near", client.near.rpc.endpoint(), ""),
        ("tron", client.tron.rpc.endpoint(), ""),
        (
            "sui",
            client.sui.grpc.endpoint(),
            "sui.rpc.v2.LedgerService/GetServiceInfo",
        ),
        ("account", config.account_endpoint, "/v3/erpc/token-balance"),
        ("usage", config.user_endpoint, "/v3/user/api-keys/usage"),
        ("cloudUsage", cloud.endpoint, "/v3/user/api-keys/usage"),
        ("bridgeSourceSwap", source_swap, "/get-swap/evm"),
    ] {
        assert_eq!(
            defaults["addresses"][name],
            format!("{address}{path}"),
            "{name}"
        );
    }
    for (name, endpoint) in [
        ("solana", client.solana.subscriptions.endpoint()),
        ("ethereum", client.ethereum.subscriptions.endpoint()),
        ("avalanche", client.avalanche.subscriptions.endpoint()),
        ("base", client.base.subscriptions().endpoint()),
    ] {
        assert_eq!(defaults["webSockets"][name], endpoint, "{name}");
    }
}

#[tokio::test]
async fn each_rest_call_goes_to_its_documented_path() {
    // This server answers every request with 404.
    let server = MockServer::start().await;
    let client = ErpcClient::new(
        ErpcClientConfig::new("test-secret")
            .with_account_endpoint(server.uri())
            .with_user_endpoint(server.uri()),
    )
    .unwrap();
    let cloud =
        ErpcCloudClient::new(ErpcCloudClientConfig::new("test-secret").with_endpoint(server.uri()))
            .unwrap();
    let month = MonthlyApiKeyUsageParams::default;
    let results = [
        client.account.get_token_balance().await.err(),
        client.usage.get_monthly_api_key_usage(month()).await.err(),
        cloud.usage.get_monthly_api_key_usage(month()).await.err(),
        cloud.catalog.list().await.err(),
        cloud.credit.get().await.err(),
        cloud.resources.list().await.err(),
        cloud.resources.get("vps1").await.err(),
        cloud.resources.get_status("vps1").await.err(),
    ];
    assert!(results.iter().all(Option::is_some));
    let addresses = &defaults()["addresses"];
    let documented = [
        "account",
        "usage",
        "cloudUsage",
        "cloudCatalog",
        "cloudCredit",
        "cloudResources",
        "cloudResource",
        "cloudResourceStatus",
    ]
    .map(|name| addresses[name].as_str().unwrap());
    let requests = server.received_requests().await.unwrap();
    assert_eq!(requests.len(), documented.len());
    for (request, address) in requests.iter().zip(documented) {
        assert!(
            address.ends_with(&format!(".erpc.global{}", request.url.path())),
            "{address}: {}",
            request.url
        );
    }
}

#[test]
fn a_bridge_request_takes_the_documented_time_and_a_quote_stays_valid_for_60_seconds() {
    let config = format!("{:?}", MayanSwiftV2BridgeConfig::new());
    let timeout = format!(" timeout: {:?},", timeout(&defaults()));
    assert!(config.contains(&timeout), "{config}");
    assert!(
        config.contains(" minimum_quote_validity_seconds: 60,"),
        "{config}"
    );
}

#[tokio::test]
async fn a_batch_holds_the_documented_number_of_calls() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(|request: &Request| {
            let calls: Vec<Value> = request.body_json().unwrap();
            let answers: Vec<Value> = calls
                .iter()
                .map(|call| json!({ "jsonrpc": "2.0", "id": call["id"], "result": 1 }))
                .collect();
            ResponseTemplate::new(200).set_body_json(answers)
        })
        .mount(&server)
        .await;
    let limit = usize::try_from(defaults()["batchLimit"].as_u64().unwrap()).unwrap();
    let hosted = ErpcClientConfig::new("test-secret").with_endpoint(server.uri());
    let direct = ErpcClientConfig::for_rpc().with_ethereum_rpc(server.uri());
    for config in [hosted, direct] {
        let rpc = ErpcClient::new(config).unwrap().ethereum.rpc;
        let calls = |count| rpc.batch(vec![RpcBatchCall::without_params("eth_chainId"); count]);
        assert_eq!(calls(limit).unwrap().send().await.unwrap().len(), limit);
        let error = calls(limit + 1).unwrap().send().await.unwrap_err();
        assert!(
            matches!(error, ErpcError::InvalidResponse { .. }),
            "{error:?}"
        );
    }
}

#[cfg(feature = "swqos")]
#[path = "support/swqos_entry.rs"]
#[allow(dead_code)]
mod swqos_entry;

#[cfg(feature = "swqos")]
mod swqos {
    use std::{
        net::{SocketAddr, UdpSocket},
        time::Duration,
    };

    use super::swqos_entry::{EntryOptions, FakeEntry, random_identity};
    use erpc_sdk::swqos::{
        ConfirmOptions, ConnectError, SendError, Swqos, SwqosCommitment, SwqosError, SwqosRegion,
    };

    async fn connect(address: SocketAddr) -> Result<Swqos, SwqosError> {
        Swqos::builder()
            .identity(random_identity())
            .regions([SwqosRegion::Frankfurt])
            .endpoint(SwqosRegion::Frankfurt, address)
            .connect()
            .await
    }

    #[test]
    fn a_landing_is_read_every_400_milliseconds_for_90_seconds() {
        assert_eq!(
            ConfirmOptions::default(),
            ConfirmOptions {
                commitment: SwqosCommitment::Confirmed,
                timeout: Duration::from_secs(90),
                poll_interval: Duration::from_millis(400),
                initial_timeout: Duration::from_secs(5),
            }
        );
    }

    #[tokio::test]
    async fn a_connect_takes_at_most_5_seconds() {
        let silent = UdpSocket::bind("127.0.0.1:0").unwrap();
        let error = connect(silent.local_addr().unwrap()).await.unwrap_err();
        assert!(
            matches!(&error, SwqosError::Connect(ConnectError::Timeout { after, .. })
                if *after == Duration::from_secs(5)),
            "{error:?}"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_send_takes_at_most_2_seconds() {
        let entry = FakeEntry::start(EntryOptions {
            max_uni_streams: 0,
            ..EntryOptions::default()
        });
        let swqos = connect(entry.address()).await.unwrap();
        let vectors: serde_json::Value =
            serde_json::from_str(include_str!("../../../registry/swqos-check-vectors.json"))
                .unwrap();
        let transaction = vectors["vectors"][0]["hex"].as_str().unwrap();
        let bytes: Vec<u8> = (0..transaction.len())
            .step_by(2)
            .map(|index| u8::from_str_radix(&transaction[index..index + 2], 16).unwrap())
            .collect();
        let error = swqos.send(bytes).await.unwrap_err();
        assert!(
            matches!(&error, SwqosError::Send(SendError::Timeout { after, .. })
                if *after == Duration::from_secs(2)),
            "{error:?}"
        );
        swqos.close().await;
    }
}
