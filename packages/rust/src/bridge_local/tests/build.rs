//! Prepares and builds against local servers and compares with the frozen plans and transactions.

use std::collections::HashMap;

use serde_json::Value;
use wiremock::{
    Mock, MockServer, Request, Respond, ResponseTemplate,
    matchers::{body_string, method},
};

use super::{fixture, normalized_quote};
use crate::{
    RpcEndpointConfig,
    bridge::MayanSwiftV2BridgeClient,
    bridge_local::{
        build::build_local_unsigned,
        plan::prepare_source_swap,
        types::{MayanSwiftV2LocalBuildRequest, MayanSwiftV2LocalContext},
    },
};

struct RpcResponder {
    responses: HashMap<String, String>,
}

impl Respond for RpcResponder {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let body = String::from_utf8(request.body.clone()).expect("RPC request UTF-8");
        let parsed = serde_json::from_str::<Value>(&body).expect("RPC request JSON");
        let method = parsed["method"].as_str().expect("RPC method");
        ResponseTemplate::new(200)
            .set_body_string(self.responses.get(method).expect("RPC response").clone())
    }
}

#[tokio::test]
async fn local_prepare_uses_the_anonymous_source_swap_endpoint() {
    let fixture = fixture();
    let quote = normalized_quote(&fixture, 0);
    let context = MayanSwiftV2LocalContext {
        quote,
        swapper_address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
        destination_address: "HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b".to_owned(),
        order_nonce: "0x00112233445566778899aabbccddeeff".to_owned(),
    };
    let source_server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string(
                fixture["sourceSwapMocks"][0]["response"]["body"]
                    .as_str()
                    .expect("source swap body"),
            ),
        )
        .expect(1)
        .mount(&source_server)
        .await;
    let client = MayanSwiftV2BridgeClient::new(
        crate::bridge::MayanSwiftV2BridgeConfig::new().with_local_build(
            crate::bridge::MayanSwiftV2LocalBuildConfig::new()
                .with_source_swap_endpoint(source_server.uri()),
        ),
    )
    .expect("local client")
    .with_clock(|| 1_789_600_000);
    let plan = prepare_source_swap(&client, context, None)
        .await
        .expect("local plan");
    let expected = fixture["cases"]
        .as_array()
        .and_then(|cases| {
            cases
                .iter()
                .find(|case| case["caseId"] == "prepare-eurc-ethereum-to-solana")
        })
        .and_then(|case| case["expected"]["value"].as_object())
        .cloned()
        .map(Value::Object)
        .expect("expected plan");
    assert_eq!(serde_json::to_value(plan).expect("plan JSON"), expected);
}

#[tokio::test]
async fn local_usdc_evm_build_matches_the_frozen_transaction() {
    let fixture = fixture();
    let quote = normalized_quote(&fixture, 2);
    let client = MayanSwiftV2BridgeClient::new(
        crate::bridge::MayanSwiftV2BridgeConfig::new()
            .with_local_build(crate::bridge::MayanSwiftV2LocalBuildConfig::new()),
    )
    .expect("local client")
    .with_clock(|| 1_789_600_000);
    let context = MayanSwiftV2LocalContext {
        quote: quote.clone(),
        swapper_address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
        destination_address: "HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b".to_owned(),
        order_nonce: "0x112233445566778899aabbccddeeff00".to_owned(),
    };
    let plan = prepare_source_swap(&client, context.clone(), None)
        .await
        .expect("USDC plan");
    let rpc_server = MockServer::start().await;
    for index in 0..3 {
        let mock = &fixture["rpcMocks"][index];
        Mock::given(method("POST"))
            .and(body_string(
                mock["request"]["body"].as_str().expect("RPC request body"),
            ))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(
                    mock["response"]["body"]
                        .as_str()
                        .expect("RPC response body"),
                ),
            )
            .expect(1)
            .mount(&rpc_server)
            .await;
    }
    let build_client = MayanSwiftV2BridgeClient::new(
        crate::bridge::MayanSwiftV2BridgeConfig::new().with_local_build(
            crate::bridge::MayanSwiftV2LocalBuildConfig::new()
                .with_ethereum_rpc(RpcEndpointConfig::new(rpc_server.uri())),
        ),
    )
    .expect("local build client")
    .with_clock(|| 1_789_600_000);
    let build = build_client
        .build_local_unsigned(MayanSwiftV2LocalBuildRequest {
            quote,
            swapper_address: context.swapper_address,
            destination_address: context.destination_address,
            order_nonce: context.order_nonce,
            source_swap_plan: plan,
        })
        .await
        .expect("USDC local build");
    let expected = fixture["cases"]
        .as_array()
        .and_then(|cases| {
            cases
                .iter()
                .find(|case| case["caseId"] == "build-usdc-ethereum-to-solana")
        })
        .and_then(|case| case["expected"]["value"].as_object())
        .cloned()
        .map(Value::Object)
        .expect("expected USDC build");
    assert_eq!(serde_json::to_value(build).expect("build JSON"), expected);
}

#[tokio::test]
async fn local_solana_prepare_matches_the_frozen_plan() {
    let fixture = fixture();
    let quote = normalized_quote(&fixture, 1);
    let context = MayanSwiftV2LocalContext {
        quote,
        swapper_address: "HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b".to_owned(),
        destination_address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
        order_nonce: "0x102132435465768798a9bacbdcedfe0f".to_owned(),
    };
    let source_server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string(
                fixture["sourceSwapMocks"][1]["response"]["body"]
                    .as_str()
                    .expect("source swap body"),
            ),
        )
        .expect(1)
        .mount(&source_server)
        .await;
    let client = MayanSwiftV2BridgeClient::new(
        crate::bridge::MayanSwiftV2BridgeConfig::new().with_local_build(
            crate::bridge::MayanSwiftV2LocalBuildConfig::new()
                .with_source_swap_endpoint(source_server.uri()),
        ),
    )
    .expect("local client")
    .with_clock(|| 1_789_600_000);
    let plan = prepare_source_swap(&client, context, None)
        .await
        .expect("Solana plan");
    let expected = fixture["cases"]
        .as_array()
        .and_then(|cases| {
            cases
                .iter()
                .find(|case| case["caseId"] == "prepare-eurc-solana-to-ethereum")
        })
        .and_then(|case| case["expected"]["value"].as_object())
        .cloned()
        .map(Value::Object)
        .expect("expected Solana plan");
    assert_eq!(serde_json::to_value(plan).expect("plan JSON"), expected);
}

#[tokio::test]
async fn local_solana_build_matches_the_frozen_transaction() {
    let fixture = fixture();
    let quote = normalized_quote(&fixture, 1);
    let context = MayanSwiftV2LocalContext {
        quote: quote.clone(),
        swapper_address: "HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b".to_owned(),
        destination_address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
        order_nonce: "0x102132435465768798a9bacbdcedfe0f".to_owned(),
    };
    let source_server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string(
                fixture["sourceSwapMocks"][1]["response"]["body"]
                    .as_str()
                    .expect("source swap body"),
            ),
        )
        .expect(1)
        .mount(&source_server)
        .await;
    let prepare_client = MayanSwiftV2BridgeClient::new(
        crate::bridge::MayanSwiftV2BridgeConfig::new().with_local_build(
            crate::bridge::MayanSwiftV2LocalBuildConfig::new()
                .with_source_swap_endpoint(source_server.uri()),
        ),
    )
    .expect("prepare client")
    .with_clock(|| 1_789_600_000);
    let plan = prepare_source_swap(&prepare_client, context.clone(), None)
        .await
        .expect("Solana plan");
    let rpc_server = MockServer::start().await;
    let responses = [4_usize, 5, 6]
        .into_iter()
        .map(|index| {
            let request = serde_json::from_str::<Value>(
                fixture["rpcMocks"][index]["request"]["body"]
                    .as_str()
                    .expect("RPC request body"),
            )
            .expect("RPC request JSON");
            (
                request["method"].as_str().expect("RPC method").to_owned(),
                fixture["rpcMocks"][index]["response"]["body"]
                    .as_str()
                    .expect("RPC response body")
                    .to_owned(),
            )
        })
        .collect::<HashMap<_, _>>();
    Mock::given(method("POST"))
        .respond_with(RpcResponder { responses })
        .mount(&rpc_server)
        .await;
    let build_client = MayanSwiftV2BridgeClient::new(
        crate::bridge::MayanSwiftV2BridgeConfig::new().with_local_build(
            crate::bridge::MayanSwiftV2LocalBuildConfig::new()
                .with_solana_rpc(RpcEndpointConfig::new(rpc_server.uri())),
        ),
    )
    .expect("build client")
    .with_clock(|| 1_789_600_000);
    let build = build_local_unsigned(
        &build_client,
        MayanSwiftV2LocalBuildRequest {
            quote,
            swapper_address: context.swapper_address,
            destination_address: context.destination_address,
            order_nonce: context.order_nonce,
            source_swap_plan: plan,
        },
        None,
    )
    .await
    .expect("Solana build");
    let expected = fixture["cases"]
        .as_array()
        .and_then(|cases| {
            cases
                .iter()
                .find(|case| case["caseId"] == "build-eurc-solana-to-ethereum")
        })
        .and_then(|case| case["expected"]["value"].as_object())
        .cloned()
        .map(Value::Object)
        .expect("expected Solana build");
    assert_eq!(serde_json::to_value(build).expect("build JSON"), expected);
}
