//! Replays the shared execution fixtures and writes the native swap execution parity snapshot.

use std::{env, fs, path::Path, time::Duration};

use serde::Serialize;
use serde_json::{Map, Value, json};
use tokio::{net::TcpListener, task::JoinHandle};
use tokio_util::sync::CancellationToken;

use super::server::{
    fixed_fixture_clock, fixture_value, push_behavior, read_http_json, write_http_json,
    write_http_rpc_error,
};
use crate::{
    dex_catalog::DEX_CATALOG_CONTENT_DIGEST,
    generated::swap_execution_capabilities::{
        SWAP_EXECUTION_CAPABILITIES_AS_OF_DATE, SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST,
    },
    swap::{
        errors::{SwapExecutionErrorCode, SwapExecutionResult},
        types::PrepareExactInputSwapRequest,
    },
};

fn execution_fixture_value() -> Value {
    fixture_value("swap-execution-cases.json")
}

fn execution_address_word(address: &str) -> String {
    format!("0x{}{}", "00".repeat(12), &address[2..])
}

fn mutate_execution_response(mutation: Option<&str>, index: usize, value: Value) -> Value {
    match (mutation, index) {
        (Some("emptyRouterCode"), 11) => json!("0x"),
        (Some("wrongFactory"), 12) => json!(execution_address_word(
            "0x1111111111111111111111111111111111111111"
        )),
        (Some("wrongWrapped"), 13) => json!(execution_address_word(
            "0x2222222222222222222222222222222222222222"
        )),
        (Some("malformedRouterQuote"), 14) => json!("0x20"),
        (Some("wrongRouterQuote"), 14) => {
            let Some(value) = value.as_str() else {
                return value;
            };
            let mut value = value.to_owned();
            value.pop();
            value.push('b');
            json!(value)
        }
        (Some("quoteStale"), 9) | (Some("staleAfterRouter"), 15) => json!({
            "number": "0x18c7f20",
            "hash": format!("0x{}", "aa".repeat(32)),
            "timestamp": "0x6aa99537",
        }),
        _ => value,
    }
}

async fn start_execution_fixture_server(case: &Value) -> (String, JoinHandle<Vec<Value>>) {
    let responses = case
        .get("rpcResponses")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let expected_trace = case
        .get("rpcTrace")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let mutation = case
        .get("mutation")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("execution fixture listener");
    let address = listener
        .local_addr()
        .expect("execution fixture listener address");
    let handle = tokio::spawn(async move {
        let mut captured = Vec::with_capacity(expected_trace);
        let mut response_index = 0_usize;
        while captured.len() < expected_trace {
            let (mut stream, _) = listener
                .accept()
                .await
                .expect("execution fixture connection");
            let Some(request) = read_http_json(&mut stream).await else {
                continue;
            };
            let index = captured.len();
            let id = request.get("id").cloned().unwrap_or_else(|| json!(1));
            captured.push(request);
            let rpc_error = match mutation.as_deref() {
                Some("preflightProviderError") if index == 0 => {
                    Some((-32_001, "provider preflight failure"))
                }
                Some("routerRevert") if index == 17 => Some((-32_000, "execution reverted")),
                Some("routerRevertCode3") if index == 17 => Some((
                    3,
                    "execution reverted: ERC20: transfer amount exceeds balance",
                )),
                Some("routerNonRevertCode3") if index == 17 => Some((3, "invalid router request")),
                Some("routerProviderError") if index == 17 => {
                    Some((-32_001, "provider simulation failure"))
                }
                _ => None,
            };
            if let Some((code, message)) = rpc_error {
                write_http_rpc_error(&mut stream, &id, code, message).await;
                break;
            }
            let response = responses
                .get(response_index)
                .cloned()
                .unwrap_or(Value::Null);
            response_index += 1;
            let response = mutate_execution_response(mutation.as_deref(), index, response);
            write_http_json(
                &mut stream,
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": response,
                }),
            )
            .await;
        }
        captured
    });
    (format!("http://{address}"), handle)
}

fn execution_actual_outcome<T: Serialize>(result: SwapExecutionResult<T>) -> Value {
    match result {
        Ok(value) => json!({
            "kind": "success",
            "value": serde_json::to_value(value).expect("execution result serializes"),
        }),
        Err(error) => match error.code_string() {
            Some(code) => json!({ "kind": "sdk-error", "code": code }),
            None => json!({
                "kind": "transport-error",
                "sourcePreserved": error.upstream().is_some(),
            }),
        },
    }
}

fn expected_execution_outcome(outcome: &Value) -> Value {
    let mut expected = outcome.clone();
    if expected.get("kind").and_then(Value::as_str) != Some("success") {
        return expected;
    }
    let Some(value) = expected.get_mut("value").and_then(Value::as_object_mut) else {
        return expected;
    };
    if let Some(preparation) = value.get_mut("preparation").and_then(Value::as_object_mut) {
        preparation.insert(
            "executionCapabilityDigest".to_owned(),
            json!(SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST),
        );
        if let Some(quote) = preparation.get_mut("quote").and_then(Value::as_object_mut) {
            quote.insert(
                "tokenCatalogDigest".to_owned(),
                json!(crate::TOKEN_CATALOG_CONTENT_DIGEST),
            );
            quote.insert(
                "dexCatalogDigest".to_owned(),
                json!(DEX_CATALOG_CONTENT_DIGEST),
            );
        }
    } else {
        value.insert(
            "executionCapabilityDigest".to_owned(),
            json!(SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST),
        );
        if let Some(quote) = value.get_mut("quote").and_then(Value::as_object_mut) {
            quote.insert(
                "tokenCatalogDigest".to_owned(),
                json!(crate::TOKEN_CATALOG_CONTENT_DIGEST),
            );
            quote.insert(
                "dexCatalogDigest".to_owned(),
                json!(DEX_CATALOG_CONTENT_DIGEST),
            );
        }
    }
    expected
}

async fn execute_execution_fixture_case(case: &Value) -> (Value, Vec<Value>) {
    let request_value = case.get("request").expect("execution fixture request");
    let Ok(request) = serde_json::from_value::<PrepareExactInputSwapRequest>(request_value.clone())
    else {
        return (
            json!({
                "kind": "sdk-error",
                "code": SwapExecutionErrorCode::InvalidArgument.as_str(),
            }),
            Vec::new(),
        );
    };
    let mutation = case.get("mutation").and_then(Value::as_str);
    if mutation == Some("cancelBeforeFirstRpc") {
        let cancellation = CancellationToken::new();
        cancellation.cancel();
        let client = crate::ErpcClient::new_with_swap_clock(
            crate::ErpcClientConfig::new("parity")
                .with_endpoint("http://127.0.0.1:1")
                .with_avalanche_endpoint("http://127.0.0.1:1")
                .with_account_endpoint("http://127.0.0.1:1")
                .with_user_endpoint("http://127.0.0.1:1"),
            fixed_fixture_clock,
        )
        .expect("cancellation fixture client");
        let result = client
            .swap
            .simulate_exact_input_swap_with(&request, Some(&cancellation))
            .await;
        return (execution_actual_outcome(result), Vec::new());
    }

    let (endpoint, server) = if case
        .get("rpcResponses")
        .and_then(Value::as_array)
        .is_some_and(|responses| !responses.is_empty())
    {
        let (endpoint, server) = start_execution_fixture_server(case).await;
        (endpoint, Some(server))
    } else {
        ("http://127.0.0.1:1".to_owned(), None)
    };
    let client = crate::ErpcClient::new_with_swap_clock(
        crate::ErpcClientConfig::new("parity")
            .with_endpoint(&endpoint)
            .with_avalanche_endpoint(&endpoint)
            .with_account_endpoint(&endpoint)
            .with_user_endpoint(&endpoint),
        fixed_fixture_clock,
    )
    .expect("execution fixture client");
    let result = match case.get("method").and_then(Value::as_str) {
        Some("prepare") => {
            execution_actual_outcome(client.swap.prepare_exact_input_swap(&request).await)
        }
        Some("simulate") => {
            execution_actual_outcome(client.swap.simulate_exact_input_swap(&request).await)
        }
        _ => json!({
            "kind": "sdk-error",
            "code": SwapExecutionErrorCode::InvalidArgument.as_str(),
        }),
    };
    let captured = if let Some(server) = server {
        tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .expect("execution fixture server completed")
            .expect("execution fixture server task joined")
    } else {
        Vec::new()
    };
    let trace = captured
        .into_iter()
        .map(|request| {
            json!({
                "method": request.get("method").cloned().unwrap_or(Value::Null),
                "params": request.get("params").cloned().unwrap_or(Value::Null),
            })
        })
        .collect();
    (result, trace)
}

#[tokio::test]
async fn replays_the_shared_swap_execution_cases() {
    let fixture = execution_fixture_value();
    let mut behavior = Map::from_iter([
        ("prepare".to_owned(), json!([])),
        ("simulate".to_owned(), json!([])),
    ]);
    for case in fixture
        .get("cases")
        .and_then(Value::as_array)
        .expect("execution fixture cases")
    {
        let case_id = case
            .get("caseId")
            .and_then(Value::as_str)
            .expect("execution fixture case ID");
        let method = case
            .get("method")
            .and_then(Value::as_str)
            .expect("execution fixture method");
        let (actual, trace) = execute_execution_fixture_case(case).await;
        let expected =
            expected_execution_outcome(case.get("outcome").expect("execution fixture outcome"));
        assert_eq!(actual, expected, "native result mismatch for {case_id}");
        let expected_trace = case
            .get("rpcTrace")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        assert_eq!(
            trace, expected_trace,
            "native RPC trace mismatch for {case_id}"
        );
        push_behavior(
            &mut behavior,
            method,
            json!({
                "caseId": case_id,
                "outcome": actual,
                "rpcTrace": trace,
            }),
        );
    }
    let snapshot = json!({
        "snapshotVersion": 1,
        "snapshotKind": "swap-execution-native-runtime",
        "language": "rust",
        "runtime": concat!(
            "Rust compiled-library unit tests (erpc-sdk ",
            env!("CARGO_PKG_VERSION"),
            ")"
        ),
        "capabilityAsOfDate": SWAP_EXECUTION_CAPABILITIES_AS_OF_DATE,
        "capabilityDigest": SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST,
        "behavior": behavior,
    });
    let Some(output) = env::var_os("ERPC_SDK_SWAP_EXECUTION_PARITY_OUTPUT") else {
        return;
    };
    let output = Path::new(&output);
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent).expect("execution parity output directory");
    }
    let mut encoded = serde_json::to_vec_pretty(&snapshot).expect("execution snapshot serializes");
    encoded.push(b'\n');
    fs::write(output, encoded).expect("execution parity snapshot write");
}
