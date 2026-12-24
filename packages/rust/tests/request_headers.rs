//! An endpoint gets one header of each name: the last of the caller's, or that of the SDK.

use erpc_sdk::{
    ErpcClient, ErpcClientConfig, ErpcCloudClient, ErpcCloudClientConfig, MonthlyApiKeyUsageParams,
    RpcEndpointConfig,
};
use wiremock::MockServer;

const HEADERS: [(&str, &str); 5] = [
    ("Accept", "text/html"),
    ("content-type", "text/html"),
    ("AUTHORIZATION", "Bearer mine"),
    ("X-Note", "first"),
    ("x-note", "last"),
];
const JSON: &str = "application/json";
const SUI: &str = "application/grpc-web+proto";

#[tokio::test]
async fn an_endpoint_gets_one_header_of_each_name() {
    // It answers every request with HTTP 404.
    let server = MockServer::start().await;
    let url = server.uri();
    let with_login = url.replace("//", "//name:word@");
    let mut config = ErpcClientConfig::new("key")
        .with_endpoint(&url)
        .with_sui_endpoint(&url)
        .with_account_endpoint(&url)
        .with_user_endpoint(with_login);
    let mut cloud = ErpcCloudClientConfig::new("key").with_endpoint(&url);
    for (name, value) in HEADERS {
        config = config.with_header(name, value);
        cloud = cloud.with_header(name, value);
    }
    let hosted = ErpcClient::new(config).unwrap();
    let cloud = ErpcCloudClient::new(cloud).unwrap();
    let node = RpcEndpointConfig::new(&url).with_headers(HEADERS);
    let direct = ErpcClient::new(ErpcClientConfig::for_rpc().with_solana_rpc(node)).unwrap();

    let (solana, bitcoin) = (&hosted.solana.rpc, &hosted.bitcoin.rpc);
    let month = MonthlyApiKeyUsageParams::default();
    let mut expected = Vec::new();
    direct.solana.rpc.get_health().send().await.unwrap_err();
    expected.push([JSON, JSON, "Bearer mine", "last"]);
    solana.get_health().send().await.unwrap_err();
    expected.push([JSON, JSON, "Bearer mine", "last"]);
    bitcoin.get_block_count().send().await.unwrap_err();
    expected.push([JSON, JSON, "Bearer key", "last"]);
    hosted.sui.grpc.get_service_info().send().await.unwrap_err();
    expected.push([SUI, SUI, "Bearer key", "last"]);
    // The SDK has no `Content-Type` for a request without a body.
    hosted.account.get_token_balance().await.unwrap_err();
    expected.push([JSON, "text/html", "Bearer key", "last"]);
    let usage = hosted.usage.get_monthly_api_key_usage(month).await;
    usage.unwrap_err();
    expected.push([JSON, "text/html", "Bearer key", "last"]);
    cloud.catalog.list().await.unwrap_err();
    expected.push([JSON, "text/html", "Bearer key", "last"]);

    let requests = server.received_requests().await.unwrap();
    assert_eq!(requests.len(), expected.len());
    for (request, values) in requests.iter().zip(expected) {
        let names = ["accept", "content-type", "authorization", "x-note"];
        for (name, value) in names.into_iter().zip(values) {
            let sent: Vec<_> = request.headers.get_all(name).iter().collect();
            assert_eq!(sent, [value], "{name} of {}", request.url);
        }
    }
}
