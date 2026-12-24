//! Runs one fixture case against the client.

use std::time::Duration;

use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::{fixed_clock, fixture_case, normalize_trace, server::start_provider_server};
use crate::bridge::{
    client::MayanSwiftV2BridgeClient,
    config::MayanSwiftV2BridgeConfig,
    errors::BridgeErrorCode,
    types::{
        MayanSwiftV2BuildRequest, MayanSwiftV2Quote, MayanSwiftV2QuoteRequest,
        MayanSwiftV2StatusRequest,
    },
};

/// How long a client waits for an answer that never comes. Its request has to
/// arrive in this time, on a busy machine too.
const GIVE_UP: Duration = Duration::from_millis(300);

fn apply_quote_mutation(
    mut quote: MayanSwiftV2Quote,
    mutation: Option<&Value>,
) -> MayanSwiftV2Quote {
    let Some(mutation) = mutation else {
        return quote;
    };
    let Some(mutation) = mutation.as_object() else {
        panic!("unsupported bridge quote mutation");
    };
    let kind = mutation
        .get("kind")
        .and_then(Value::as_str)
        .expect("quote mutation kind");
    match kind {
        "normalized-set" => {
            let mut keys = mutation.keys().cloned().collect::<Vec<_>>();
            keys.sort();
            assert_eq!(keys, vec!["kind", "path", "value"]);
            match mutation.get("path").and_then(Value::as_str) {
                Some("sourceSwap.required") => {
                    assert_eq!(mutation.get("value"), Some(&Value::Bool(true)));
                    quote.source_swap.required = true;
                }
                Some("sourceTokenDeploymentId") => {
                    let value = mutation
                        .get("value")
                        .and_then(Value::as_str)
                        .expect("source token deployment mutation value");
                    assert!(matches!(value, "deployment-0008" | "deployment-0011"));
                    quote.source_token_deployment_id = value.to_owned();
                }
                _ => panic!("unsupported normalized quote mutation"),
            }
        }
        "raw-replace" => {
            let mut keys = mutation.keys().cloned().collect::<Vec<_>>();
            keys.sort();
            assert_eq!(keys, vec!["from", "kind", "path", "to"]);
            assert_eq!(
                mutation.get("path").and_then(Value::as_str),
                Some("rawSignedQuoteJson")
            );
            let from = mutation
                .get("from")
                .and_then(Value::as_str)
                .expect("raw quote mutation source");
            let to = mutation
                .get("to")
                .and_then(Value::as_str)
                .expect("raw quote mutation replacement");
            assert!(quote.raw_signed_quote_json.contains(from));
            quote.raw_signed_quote_json = quote.raw_signed_quote_json.replacen(from, to, 1);
        }
        _ => panic!("unsupported bridge quote mutation"),
    }
    quote
}

pub(super) fn bridge_config(
    builder_endpoint: &str,
    explorer_endpoint: &str,
    case: &Value,
) -> MayanSwiftV2BridgeConfig {
    let mut config = MayanSwiftV2BridgeConfig::new()
        .with_builder_endpoint(builder_endpoint)
        .with_explorer_endpoint(explorer_endpoint);
    if case["config"]["allowUnauthenticatedBuild"] == Value::Bool(true) {
        config = config.with_allow_unauthenticated_build(true);
    }
    if let Some(key) = case["config"]["builderApiKey"].as_str() {
        config = config.with_builder_api_key(key);
    }
    if let Some(seconds) = case["config"]["minimumQuoteValiditySeconds"].as_u64() {
        config = config.with_minimum_quote_validity_seconds(seconds);
    }
    if case["caseId"] == "quote-timeout" {
        config = config.with_timeout(GIVE_UP);
    }
    config
}

async fn capture_quote_for_build(fixture: &Value, quote_case_id: &str) -> MayanSwiftV2Quote {
    let quote_case = fixture_case(fixture, quote_case_id);
    let (endpoint, server) = start_provider_server(
        quote_case,
        quote_case["httpTrace"][0]["url"]
            .as_str()
            .unwrap_or("https://tx-builder.mayan.finance/quote")
            .to_owned(),
    )
    .await;
    let request: MayanSwiftV2QuoteRequest =
        serde_json::from_value(quote_case["request"].clone()).expect("quote request");
    let client = MayanSwiftV2BridgeClient::new(
        bridge_config(&endpoint, &endpoint, quote_case).with_allow_unauthenticated_build(true),
    )
    .expect("quote client")
    .with_clock(fixed_clock);
    let quote = client
        .quote_exact_input(request)
        .await
        .expect("quote")
        .into_iter()
        .next()
        .expect("selected quote");
    server.await.expect("quote server");
    quote
}

#[allow(clippy::manual_let_else, clippy::too_many_lines)]
pub(super) async fn execute_fixture_case(case: &Value, fixture: &Value) -> (Value, Vec<Value>) {
    let method = case["method"].as_str().expect("fixture method");
    let case_id = case["caseId"].as_str().expect("fixture case ID");
    match method {
        "quote" => {
            let request =
                match serde_json::from_value::<MayanSwiftV2QuoteRequest>(case["request"].clone()) {
                    Ok(request) => request,
                    Err(_) => {
                        return (
                            json!({
                                "kind": "sdk-error",
                                "code": BridgeErrorCode::InvalidArgument.as_str(),
                                "message": BridgeErrorCode::InvalidArgument.message(),
                            }),
                            Vec::new(),
                        );
                    }
                };
            if case["httpTrace"].as_array().is_some_and(Vec::is_empty) {
                let error = MayanSwiftV2BridgeClient::new(bridge_config(
                    "http://127.0.0.1:1",
                    "http://127.0.0.1:1",
                    case,
                ))
                .expect("local quote client")
                .with_clock(fixed_clock)
                .quote_exact_input(request)
                .await
                .expect_err("unsupported quote case");
                return (
                    json!({"kind":"sdk-error","code":error.code_string(),"message":error.to_string()}),
                    Vec::new(),
                );
            }
            let expected_url = case["httpTrace"][0]["url"]
                .as_str()
                .unwrap_or("https://tx-builder.mayan.finance/quote")
                .to_owned();
            let (endpoint, server) = start_provider_server(case, expected_url).await;
            let client = MayanSwiftV2BridgeClient::new(bridge_config(&endpoint, &endpoint, case))
                .expect("quote client")
                .with_clock(fixed_clock);
            let result = if case_id == "quote-aborted" {
                let cancellation = CancellationToken::new();
                let task_cancellation = cancellation.clone();
                let task_client = client.clone();
                let task = tokio::spawn(async move {
                    task_client
                        .quote_exact_input_with(request, Some(&task_cancellation))
                        .await
                });
                tokio::time::sleep(GIVE_UP).await;
                cancellation.cancel();
                task.await.expect("aborted quote task")
            } else {
                client.quote_exact_input(request).await
            };
            let captured = tokio::time::timeout(Duration::from_secs(2), server)
                .await
                .expect("quote server completed")
                .expect("quote server joined");
            let trace = normalize_trace(captured);
            let outcome = match result {
                Ok(value) => json!({
                    "kind": "success",
                    "value": serde_json::to_value(value).expect("quotes serialize"),
                }),
                Err(error) => {
                    let mut value = json!({
                        "kind": "sdk-error",
                        "code": error.code_string(),
                        "message": error.to_string(),
                    });
                    if error.code() == BridgeErrorCode::ProviderHttp {
                        let status = error.status().expect("HTTP error status");
                        value["status"] = json!(status);
                    }
                    value
                }
            };
            (outcome, trace)
        }
        "build" => {
            let quote_case_id = if case_id == "build-quote-mismatch" {
                "quote-eth-sol-synthetic"
            } else {
                case["quoteCaseId"].as_str().expect("build quote case")
            };
            let mut quote = capture_quote_for_build(fixture, quote_case_id).await;
            if let Some(mutation) = case.get("quoteMutation") {
                quote = apply_quote_mutation(quote, Some(mutation));
            }
            if case_id == "build-quote-mismatch" {
                quote.amount_in = "100000001".to_owned();
            }
            let request = MayanSwiftV2BuildRequest {
                quote,
                swapper_address: case["request"]["swapperAddress"]
                    .as_str()
                    .expect("swapper address")
                    .to_owned(),
                destination_address: case["request"]["destinationAddress"]
                    .as_str()
                    .expect("destination address")
                    .to_owned(),
                refund_address: case["request"]["refundAddress"].as_str().map(str::to_owned),
            };
            if case["httpTrace"].as_array().is_some_and(Vec::is_empty) {
                let client = MayanSwiftV2BridgeClient::new(bridge_config(
                    "http://127.0.0.1:1",
                    "http://127.0.0.1:1",
                    case,
                ))
                .expect("local build client")
                .with_clock(fixed_clock);
                let result = client.build_unsigned(request).await;
                let outcome = result.map_or_else(
                    |error| {
                        json!({"kind":"sdk-error","code":error.code_string(),"message":error.to_string()})
                    },
                    |value| json!({"kind":"success","value":serde_json::to_value(value).expect("build serialize")}),
                );
                return (outcome, Vec::new());
            }
            let expected_url = case["httpTrace"][0]["url"]
                .as_str()
                .unwrap_or("https://tx-builder.mayan.finance/build")
                .to_owned();
            let (endpoint, server) = start_provider_server(case, expected_url).await;
            let client = MayanSwiftV2BridgeClient::new(bridge_config(&endpoint, &endpoint, case))
                .expect("build client")
                .with_clock(fixed_clock);
            let result = client.build_unsigned(request).await;
            let captured = server.await.expect("build server joined");
            let outcome = result.map_or_else(
                |error| {
                    let mut value = json!({
                        "kind": "sdk-error",
                        "code": error.code_string(),
                        "message": error.to_string(),
                    });
                    if error.code() == BridgeErrorCode::ProviderHttp {
                        let status = error.status().expect("HTTP error status");
                        value["status"] = json!(status);
                    }
                    value
                },
                |value| {
                    json!({
                        "kind": "success",
                        "value": serde_json::to_value(value).expect("build serialize"),
                    })
                },
            );
            (outcome, normalize_trace(captured))
        }
        "status" => {
            let request: MayanSwiftV2StatusRequest =
                serde_json::from_value(case["request"].clone()).expect("status request");
            if case["httpTrace"].as_array().is_some_and(Vec::is_empty) {
                let error = MayanSwiftV2BridgeClient::new(bridge_config(
                    "http://127.0.0.1:1",
                    "http://127.0.0.1:1",
                    case,
                ))
                .expect("local status client")
                .with_clock(fixed_clock)
                .get_status(request)
                .await
                .expect_err("invalid status case");
                return (
                    json!({"kind":"sdk-error","code":error.code_string(),"message":error.to_string()}),
                    Vec::new(),
                );
            }
            let expected_url = case["httpTrace"][0]["url"]
                .as_str()
                .unwrap_or("https://explorer-api.mayan.finance/v3/swap/trx/hash")
                .to_owned();
            let (endpoint, server) = start_provider_server(case, expected_url).await;
            let client = MayanSwiftV2BridgeClient::new(bridge_config(&endpoint, &endpoint, case))
                .expect("status client")
                .with_clock(fixed_clock);
            let result = client.get_status(request).await;
            let captured = server.await.expect("status server joined");
            let outcome = result.map_or_else(
                |error| {
                    let mut value = json!({
                        "kind": "sdk-error",
                        "code": error.code_string(),
                        "message": error.to_string(),
                    });
                    if error.code() == BridgeErrorCode::ProviderHttp {
                        let status = error.status().expect("HTTP error status");
                        value["status"] = json!(status);
                    }
                    value
                },
                |value| {
                    json!({
                        "kind": "success",
                        "value": serde_json::to_value(value).expect("status serialize"),
                    })
                },
            );
            (outcome, normalize_trace(captured))
        }
        _ => panic!("unsupported fixture method"),
    }
}
