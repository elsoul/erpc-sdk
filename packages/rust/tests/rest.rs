#![allow(missing_docs)]

mod support;

use std::time::Duration;

use erpc_sdk::{
    CancellationToken, ErpcClient, ErpcClientConfig, ErpcCloudClient, ErpcCloudClientConfig,
    ErpcError, ErpcErrorCode, MonthlyApiKeyUsageParams,
};
use serde_json::json;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{header, method, path},
};

use support::delayed_body_server;

#[tokio::test]
async fn cloud_catalog_is_validated_and_uses_access_token() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/v4/cloud/catalog"))
        .and(header("authorization", "Bearer cloud-token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "success": true,
            "message": {
                "offerings": [{
                    "id": "compute-1",
                    "kind": "vps",
                    "name": "Compute",
                    "description": "Virtual compute",
                    "regions": ["eu"],
                    "capabilities": ["standard Solana JSON-RPC"],
                    "compute": {"tenancy": "virtual-machine"},
                    "billing": {"amountCents": 25, "unit": "cents-per-hour"}
                }]
            }
        })))
        .expect(1)
        .mount(&server)
        .await;
    let client =
        ErpcCloudClient::new(ErpcCloudClientConfig::new("cloud-token").with_endpoint(server.uri()))
            .unwrap();
    let offerings = client.catalog.list().await.unwrap();
    assert_eq!(offerings[0].id, "compute-1");
}

#[tokio::test]
async fn cloud_catalog_rejects_an_unknown_billing_unit() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "success": true,
            "message": {
                "offerings": [{
                    "id": "compute-1",
                    "kind": "vps",
                    "name": "Compute",
                    "description": "Virtual compute",
                    "regions": [],
                    "capabilities": [],
                    "billing": {"amountCents": 25, "unit": "per-day"}
                }]
            }
        })))
        .mount(&server)
        .await;
    let client =
        ErpcCloudClient::new(ErpcCloudClientConfig::new("cloud-token").with_endpoint(server.uri()))
            .unwrap();
    assert!(matches!(
        client.catalog.list().await,
        Err(ErpcError::InvalidResponse(_))
    ));
}

#[tokio::test]
async fn cloud_cancellation_covers_response_body_read() {
    let endpoint = delayed_body_server(
        r#"{"success":true,"message":{"offerings":[]}}"#,
        Duration::from_millis(500),
    )
    .await;
    let client =
        ErpcCloudClient::new(ErpcCloudClientConfig::new("cloud-token").with_endpoint(endpoint))
            .unwrap();
    let cancellation = CancellationToken::new();
    let trigger = cancellation.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(75)).await;
        trigger.cancel();
    });

    let error = client
        .catalog
        .list_with(Some(&cancellation))
        .await
        .unwrap_err();
    assert!(matches!(error, ErpcError::Aborted));
}

#[tokio::test]
async fn every_cloud_rest_operation_exposes_cancellation() {
    let client = ErpcCloudClient::new(
        ErpcCloudClientConfig::new("cloud-token").with_endpoint("http://127.0.0.1:1"),
    )
    .unwrap();
    let cancellation = CancellationToken::new();
    cancellation.cancel();

    assert!(matches!(
        client.catalog.list_with(Some(&cancellation)).await,
        Err(ErpcError::Aborted)
    ));
    assert!(matches!(
        client.credit.get_with(Some(&cancellation)).await,
        Err(ErpcError::Aborted)
    ));
    assert!(matches!(
        client.resources.list_with(Some(&cancellation)).await,
        Err(ErpcError::Aborted)
    ));
    assert!(matches!(
        client
            .resources
            .get_with("resource-1", Some(&cancellation))
            .await,
        Err(ErpcError::Aborted)
    ));
    assert!(matches!(
        client
            .resources
            .get_status_with("resource-1", Some(&cancellation))
            .await,
        Err(ErpcError::Aborted)
    ));
    assert!(matches!(
        client
            .usage
            .get_monthly_api_key_usage_with(
                MonthlyApiKeyUsageParams::default(),
                Some(&cancellation),
            )
            .await,
        Err(ErpcError::Aborted)
    ));
}

#[tokio::test]
async fn rest_timeout_covers_response_body_read() {
    let endpoint = delayed_body_server("{}", Duration::from_millis(500)).await;
    let client = erpc_sdk::ErpcClient::new(
        erpc_sdk::ErpcClientConfig::new("key")
            .with_account_endpoint(endpoint)
            .with_timeout(Duration::from_millis(75)),
    )
    .unwrap();

    let error = client.account.get_token_balance().await.unwrap_err();
    assert!(matches!(error, ErpcError::Timeout { .. }));
}

#[tokio::test]
async fn rest_json_boundary_rejects_serializer_private_keys_and_accepts_literal_strings() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/v3/erpc/token-balance"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(
            r#"{"max_tokens":100,"next_refill_at":null,"plan":"developer","remaining_tokens":75,"extra":{"nested":{"$serde_json::private::Number":"secret"}}}"#,
            "application/json",
        ))
        .expect(1)
        .mount(&server)
        .await;
    let client = erpc_sdk::ErpcClient::new(
        erpc_sdk::ErpcClientConfig::new("key").with_account_endpoint(server.uri()),
    )
    .unwrap();
    let error = client.account.get_token_balance().await.unwrap_err();
    assert_eq!(error.code(), ErpcErrorCode::InvalidResponse);
    assert!(!error.to_string().contains("secret"));

    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/v3/erpc/token-balance"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(
            r#"{"max_tokens":100,"next_refill_at":null,"plan":"developer","remaining_tokens":75,"extra":{"text":"$serde_json::private::Number","json":"{\"$serde_json::private::RawValue\":\"text\"}","marker":"__erpc_sdk_number__"}}"#,
            "application/json",
        ))
        .expect(1)
        .mount(&server)
        .await;
    let client = erpc_sdk::ErpcClient::new(
        erpc_sdk::ErpcClientConfig::new("key").with_account_endpoint(server.uri()),
    )
    .unwrap();
    let balance = client.account.get_token_balance().await.unwrap();
    assert_eq!(balance.remaining_tokens, 75);
}

#[tokio::test]
async fn rest_calls_do_not_follow_redirects() {
    let destination = MockServer::start().await;
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(302).insert_header("location", destination.uri()))
        .mount(&server)
        .await;
    let client = ErpcClient::new(
        ErpcClientConfig::new("key")
            .with_account_endpoint(server.uri())
            .with_user_endpoint(server.uri()),
    )
    .unwrap();
    let cloud =
        ErpcCloudClient::new(ErpcCloudClientConfig::new("cloud-token").with_endpoint(server.uri()))
            .unwrap();
    let usage = MonthlyApiKeyUsageParams::default();
    for sent in [
        client.account.get_token_balance().await.map(|_| ()),
        client
            .usage
            .get_monthly_api_key_usage(usage)
            .await
            .map(|_| ()),
        cloud.catalog.list().await.map(|_| ()),
    ] {
        assert!(matches!(sent, Err(ErpcError::Http { status: 302 })));
    }
    assert!(destination.received_requests().await.unwrap().is_empty());
}
