//! Native local-fixture replay used by the bridge parity capture. Keeping the
//! runner in the Rust crate makes the capture exercise the public local
//! methods while still allowing the frozen fixture's clock and loopback
//! transports to be deterministic.

mod mutation;
mod server;
mod trace;

use std::{collections::HashMap, time::Duration};

use serde::Serialize;
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;
use wiremock::MockServer;

use self::{
    mutation::{mutation, quote_for_case, set_path},
    server::{start_rpc_server, start_source_server},
    trace::{assert_rpc_trace, assert_source_trace, wait_for_requests},
};
use super::types::{
    MayanSwiftV2LocalBuildRequest, MayanSwiftV2LocalContext, MayanSwiftV2SourceSwapPlan,
};
use crate::{
    RpcEndpointConfig,
    bridge::{
        BridgeErrorCode, BridgeResult, MayanSwiftV2BridgeClient, MayanSwiftV2BridgeConfig,
        MayanSwiftV2LocalBuildConfig,
    },
};

fn local_config(
    _fixture: &Value,
    case: &Value,
    source_endpoint: Option<&str>,
    rpc_server: Option<&MockServer>,
) -> MayanSwiftV2LocalBuildConfig {
    let local = case["config"]["localBuild"]
        .as_object()
        .expect("local build config");
    let source = source_endpoint
        .map(str::to_owned)
        .or_else(|| {
            local
                .get("sourceSwapEndpoint")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "https://price-api.mayan.finance/v3".to_owned());
    let mut config = MayanSwiftV2LocalBuildConfig::new().with_source_swap_endpoint(source);
    for key in ["ethereumRpc", "solanaRpc"] {
        if mutation(case, "config-set").is_some_and(|mutation| {
            mutation["path"] == format!("localBuild.{key}") && mutation["value"].is_null()
        }) {
            continue;
        }
        let Some(endpoint) = local.get(key).filter(|value| !value.is_null()) else {
            continue;
        };
        let endpoint_object = endpoint.as_object().expect("RPC endpoint config");
        let configured_http_url = endpoint_object
            .get("httpUrl")
            .and_then(Value::as_str)
            .expect("configured RPC URL");
        let headers = endpoint_object
            .get("headers")
            .and_then(Value::as_object)
            .map(|headers| {
                headers
                    .iter()
                    .map(|(name, value)| {
                        (
                            name.clone(),
                            value.as_str().expect("configured RPC header").to_owned(),
                        )
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let rpc_url = rpc_server
            .map(MockServer::uri)
            .unwrap_or_else(|| configured_http_url.to_owned());
        let rpc = RpcEndpointConfig::new(rpc_url).with_headers(headers);
        config = if key == "ethereumRpc" {
            config.with_ethereum_rpc(rpc)
        } else {
            config.with_solana_rpc(rpc)
        }
    }
    config
}

fn plan_for_case(
    _fixture: &Value,
    case: &Value,
    plans: &HashMap<String, MayanSwiftV2SourceSwapPlan>,
) -> MayanSwiftV2SourceSwapPlan {
    let plan_id = case["sourceSwapPlanRef"]
        .as_str()
        .expect("build source plan reference");
    let mut value = serde_json::to_value(plans.get(plan_id).expect("prepared source plan"))
        .expect("plan serializes");
    if let Some(mutation) = mutation(case, "plan-set") {
        set_path(
            &mut value,
            mutation["path"].as_str().expect("plan mutation path"),
            mutation["value"].clone(),
        );
    }
    serde_json::from_value(value).expect("mutated source plan")
}

fn outcome<T: Serialize>(result: BridgeResult<T>) -> Value {
    result.map_or_else(
        |error| {
            let mut value = json!({
                "kind": "sdk-error",
                "code": error.code_string(),
                "message": error.to_string(),
            });
            if let Some(reason) = error.reason() {
                value["reason"] = json!(reason);
            }
            if let Some(status) = error.status() {
                value["status"] = json!(status);
            }
            value
        },
        |value| json!({"kind": "success", "value": value}),
    )
}

fn first_difference(left: &Value, right: &Value, path: &str) -> Option<String> {
    match (left, right) {
        (Value::Object(left), Value::Object(right)) => {
            for key in left.keys().chain(right.keys()) {
                if !left.contains_key(key) || !right.contains_key(key) {
                    return Some(format!("{path}.{key}: key presence differs"));
                }
                if let Some(difference) =
                    first_difference(&left[key], &right[key], &format!("{path}.{key}"))
                {
                    return Some(difference);
                }
            }
            None
        }
        (Value::Array(left), Value::Array(right)) => {
            if left.len() != right.len() {
                return Some(format!("{path}: lengths {} != {}", left.len(), right.len()));
            }
            for (index, (left, right)) in left.iter().zip(right).enumerate() {
                if let Some(difference) = first_difference(left, right, &format!("{path}[{index}]"))
                {
                    return Some(difference);
                }
            }
            None
        }
        _ if left == right => None,
        (Value::String(left), Value::String(right)) => {
            let first = left
                .bytes()
                .zip(right.bytes())
                .position(|(left, right)| left != right)
                .unwrap_or(left.len().min(right.len()));
            Some(format!(
                "{path}: string lengths {} != {}, first differing byte {} (left {:?}, right {:?})",
                left.len(),
                right.len(),
                first,
                &left[first.saturating_sub(16)..left.len().min(first + 32)],
                &right[first.saturating_sub(16)..right.len().min(first + 32)]
            ))
        }
        _ => Some(format!("{path}: left={left} right={right}")),
    }
}

/// One second before the deadline of the quote, whatever the case then changes in it.
fn clock_for_case(fixture: &Value, case: &Value) -> u64 {
    let quotes = fixture["quotes"].as_array().expect("fixture quotes");
    let quote = quotes
        .iter()
        .find(|entry| entry["quoteId"] == case["quoteId"])
        .expect("fixture quote");
    let deadline = quote["normalizedQuote"]["deadline"].as_str();
    deadline.expect("deadline").parse::<u64>().expect("seconds") - 1
}

async fn run_case(
    fixture: &Value,
    case: &Value,
    plans: &HashMap<String, MayanSwiftV2SourceSwapPlan>,
) -> (Value, Vec<Value>, Vec<Value>) {
    let case_id = case["caseId"].as_str().expect("case ID");
    let method = case["method"].as_str().expect("case method");
    let quote = quote_for_case(fixture, case);
    let context = MayanSwiftV2LocalContext {
        quote: quote.clone(),
        swapper_address: case["context"]["swapperAddress"]
            .as_str()
            .expect("swapper address")
            .to_owned(),
        destination_address: case["context"]["destinationAddress"]
            .as_str()
            .expect("destination address")
            .to_owned(),
        order_nonce: case["context"]["orderNonce"]
            .as_str()
            .expect("order nonce")
            .to_owned(),
    };
    let source_server = start_source_server(fixture, case).await;
    let rpc_server = start_rpc_server(fixture, case).await;
    let event = mutation(case, "transport")
        .and_then(|value| value.get("event"))
        .and_then(Value::as_str);
    let source_endpoint = source_server
        .as_ref()
        .map(|(_, endpoint)| endpoint.as_str());
    let config = local_config(fixture, case, source_endpoint, rpc_server.as_ref());
    let fixture_config = case["config"].as_object().expect("fixture config");
    let mut bridge_config = MayanSwiftV2BridgeConfig::new()
        .with_minimum_quote_validity_seconds(0)
        .with_local_build(config);
    if let Some(endpoint) = fixture_config
        .get("builderEndpoint")
        .and_then(Value::as_str)
    {
        bridge_config = bridge_config.with_builder_endpoint(endpoint);
    }
    if let Some(key) = fixture_config.get("builderApiKey").and_then(Value::as_str) {
        bridge_config = bridge_config.with_builder_api_key(key);
    }
    if event == Some("source-swap-timeout") || event == Some("rpc-timeout") {
        // The request has to arrive in this time, on a busy machine too.
        bridge_config = bridge_config.with_timeout(Duration::from_millis(300));
    }
    let client = MayanSwiftV2BridgeClient::new(bridge_config)
        .expect("local fixture client")
        .with_clock(clock_for_case(fixture, case));
    let actual = if method == "prepareSourceSwap" {
        if event == Some("source-swap-abort") {
            let cancellation = CancellationToken::new();
            let task_cancellation = cancellation.clone();
            let task_client = client.clone();
            let task = tokio::spawn(async move {
                task_client
                    .prepare_source_swap_with(context, Some(&task_cancellation))
                    .await
            });
            wait_for_requests(&source_server.as_ref().expect("source server").0, 1).await;
            cancellation.cancel();
            outcome(task.await.expect("aborted local preparation"))
        } else {
            outcome(client.prepare_source_swap(context).await)
        }
    } else {
        let plan = plan_for_case(fixture, case, plans);
        let request = MayanSwiftV2LocalBuildRequest {
            quote,
            swapper_address: context.swapper_address,
            destination_address: context.destination_address,
            order_nonce: context.order_nonce,
            source_swap_plan: plan,
        };
        if event == Some("rpc-abort") {
            let cancellation = CancellationToken::new();
            let task_cancellation = cancellation.clone();
            let task_client = client.clone();
            let task = tokio::spawn(async move {
                task_client
                    .build_local_unsigned_with(request, Some(&task_cancellation))
                    .await
            });
            wait_for_requests(rpc_server.as_ref().expect("RPC server"), 1).await;
            cancellation.cancel();
            outcome(task.await.expect("aborted local build"))
        } else {
            outcome(client.build_local_unsigned(request).await)
        }
    };
    let expected_http = case["httpTrace"].as_array().cloned().unwrap_or_default();
    let expected_rpc = case["rpcTrace"].as_array().cloned().unwrap_or_default();
    let source_requests = if let Some((server, _)) = &source_server {
        wait_for_requests(server, expected_http.len()).await
    } else {
        Vec::new()
    };
    let rpc_requests = if let Some(server) = &rpc_server {
        wait_for_requests(server, expected_rpc.len()).await
    } else {
        Vec::new()
    };
    assert_source_trace(
        case_id,
        &source_requests,
        &Value::Array(expected_http.clone()),
    );
    assert_rpc_trace(case_id, &rpc_requests, &Value::Array(expected_rpc.clone()));
    if case_id == "build-usdc-missing-source-rpc" {
        assert_eq!(actual["code"], BridgeErrorCode::LocalRpcRequired.as_str());
    }
    (actual, expected_http, expected_rpc)
}

/// Replays every local case and returns the behavior rows for the v2
/// bridge-native snapshot. The caller compares all rows to fixture
/// expectations before writing the artifact.
pub(crate) async fn replay_local_fixture(fixture: &Value) -> Map<String, Value> {
    let mut plans = HashMap::new();
    let mut behavior = Map::from_iter([
        ("prepareSourceSwap".to_owned(), Value::Array(Vec::new())),
        ("buildLocalUnsigned".to_owned(), Value::Array(Vec::new())),
    ]);
    for case in fixture["cases"].as_array().expect("local fixture cases") {
        if case["method"] != "prepareSourceSwap" {
            continue;
        }
        let (actual, http_trace, rpc_trace) = run_case(fixture, case, &plans).await;
        assert_eq!(
            actual,
            case["expected"],
            "local case outcome {}{}",
            case["caseId"],
            first_difference(&actual, &case["expected"], "")
                .map_or_else(String::new, |value| format!(": {value}"))
        );
        assert_eq!(
            Value::Array(http_trace.clone()),
            case["httpTrace"],
            "local HTTP trace"
        );
        assert_eq!(
            Value::Array(rpc_trace.clone()),
            case["rpcTrace"],
            "local RPC trace"
        );
        if actual["kind"] == "success" {
            let plan =
                serde_json::from_value::<MayanSwiftV2SourceSwapPlan>(actual["value"].clone())
                    .expect("prepared local plan");
            plans.insert(case["caseId"].as_str().expect("case ID").to_owned(), plan);
        }
        behavior["prepareSourceSwap"]
            .as_array_mut()
            .expect("prepare behavior")
            .push(json!({
                "caseId": case["caseId"],
                "outcome": actual,
                "httpTrace": http_trace,
                "rpcTrace": rpc_trace,
            }));
    }
    for case in fixture["cases"].as_array().expect("local fixture cases") {
        if case["method"] != "buildLocalUnsigned" {
            continue;
        }
        let (actual, http_trace, rpc_trace) = run_case(fixture, case, &plans).await;
        assert_eq!(
            actual,
            case["expected"],
            "local case outcome {}{}",
            case["caseId"],
            first_difference(&actual, &case["expected"], "")
                .map_or_else(String::new, |value| format!(": {value}"))
        );
        assert_eq!(
            Value::Array(http_trace.clone()),
            case["httpTrace"],
            "local HTTP trace"
        );
        assert_eq!(
            Value::Array(rpc_trace.clone()),
            case["rpcTrace"],
            "local RPC trace"
        );
        behavior["buildLocalUnsigned"]
            .as_array_mut()
            .expect("build behavior")
            .push(json!({
                "caseId": case["caseId"],
                "outcome": actual,
                "httpTrace": http_trace,
                "rpcTrace": rpc_trace,
            }));
    }
    for rows in behavior.values_mut() {
        rows.as_array_mut()
            .expect("behavior rows")
            .sort_by(|left, right| left["caseId"].as_str().cmp(&right["caseId"].as_str()));
    }
    behavior
}
