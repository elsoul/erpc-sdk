//! A batch gives the value or the error of each call. All languages share the cases.

use erpc_sdk::{
    CancellationToken, ErpcClient, ErpcClientConfig, ErpcError, RequestOptions, Result,
    RpcBatchCall, RpcEndpointConfig, RpcNamespace,
};
use serde_json::{Value, json};
use wiremock::{Mock, MockServer, Request, ResponseTemplate, matchers::method};

/// Every namespace that can send a batch.
fn namespaces(client: &ErpcClient) -> Vec<(&'static str, &RpcNamespace)> {
    macro_rules! chains {
        ($($chain:ident),+) => { vec![$((stringify!($chain), &*client.$chain.rpc)),+] };
    }
    let mut namespaces = chains![
        arbitrum,
        arc,
        avalanche,
        base,
        bitcoin,
        bsc,
        ethereum,
        hyperliquid,
        kaia,
        monad,
        near,
        optimism,
        polygon,
        robinhood,
        solana,
        soneium,
        tron
    ];
    namespaces.extend([
        ("solana.analytics", &*client.solana.analytics),
        ("solana.das", &*client.solana.das),
        ("solana.history", &*client.solana.history),
    ]);
    namespaces
}

/// A client that sends a key to `url`, or one that has `url` as the caller's own nodes.
fn client(url: &str, api_key: Option<&str>) -> ErpcClient {
    macro_rules! set {
        ($config:expr, $value:expr, $($setter:ident)+) => { $config$(.$setter($value))+ };
    }
    let node = RpcEndpointConfig::new(format!("{url}/path-secret?token=query-secret"))
        .with_header("authorization", "Bearer header-secret");
    let config = match api_key {
        Some(key) => set!(ErpcClientConfig::new(key), url,
            with_endpoint with_arbitrum_endpoint with_arc_endpoint with_avalanche_endpoint
            with_base_endpoint with_bsc_endpoint with_hyperliquid_endpoint with_kaia_endpoint
            with_monad_endpoint with_near_endpoint with_optimism_endpoint with_polygon_endpoint
            with_robinhood_endpoint with_soneium_endpoint with_tron_endpoint),
        None => set!(ErpcClientConfig::for_rpc(), node.clone(),
            with_arbitrum_rpc with_arc_rpc with_avalanche_c_rpc with_base_rpc with_bitcoin_rpc
            with_bsc_rpc with_ethereum_rpc with_hyperliquid_rpc with_kaia_rpc with_monad_rpc
            with_near_rpc with_optimism_rpc with_polygon_rpc with_robinhood_rpc with_solana_rpc
            with_soneium_rpc with_tron_rpc),
    };
    ErpcClient::new(config).unwrap()
}

/// Answers each batch with what `answer` makes of its calls.
async fn serve(answer: impl Fn(&Value) -> ResponseTemplate + Send + Sync + 'static) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(move |request: &Request| answer(&request.body_json().unwrap()))
        .mount(&server)
        .await;
    server
}

/// The answer that a shared case describes.
fn answer(case: &Value, sent: &Value) -> ResponseTemplate {
    let body = case["response"].as_array().map(|answers| {
        answers
            .iter()
            .map(|answer| {
                let mut answer = answer.clone();
                if let Some(call) = answer["call"].as_u64() {
                    answer["id"] = sent[usize::try_from(call).unwrap()]["id"].clone();
                }
                answer
            })
            .collect::<Value>()
    });
    let status = case["status"].as_u64().unwrap_or(200);
    ResponseTemplate::new(u16::try_from(status).unwrap())
        .set_body_json(body.as_ref().unwrap_or(&case["body"]))
}

fn assert_error(place: &str, error: &ErpcError, expected: &Value) {
    let hidden = expected["hidden"].as_str();
    let kind = match error {
        ErpcError::Http { status } if expected["status"] == *status => "http",
        ErpcError::InvalidResponse(_) => "invalid-response",
        ErpcError::JsonRpc {
            code,
            message,
            data,
        } if expected["code"] == *code
            && (hidden.is_some()
                || (expected["message"] == *message && expected.get("data") == data.as_ref())) =>
        {
            "json-rpc"
        }
        _ => "another",
    };
    assert_eq!(expected["kind"], kind, "{place}: {error:?}, not {expected}");
    let shown = format!("{error} {error:?}");
    assert!(!shown.contains("secret"), "{place}: {shown}");
    if let Some(hidden) = hidden {
        assert!(!shown.contains(hidden), "{place}: {shown}");
        assert_eq!(shown.matches("[REDACTED]").count(), 3, "{place}: {shown}");
    }
}

/// The error of the batch, or how each call ended.
fn outcome(results: Result<Vec<Result<Value>>>) -> String {
    let results = match results {
        Ok(results) => results,
        Err(error) => return format!("{}: {error}", error.code()),
    };
    let results = results.iter().map(|result| match result {
        Ok(value) => value.to_string(),
        Err(error) => error.code().to_string(),
    });
    results.collect::<Vec<_>>().join(" ")
}

#[tokio::test]
async fn a_batch_ends_as_the_shared_cases_say() {
    let fixture = include_str!("../../../registry/fixtures/batch-settled-cases.json");
    let fixture: Value = serde_json::from_str(fixture).unwrap();
    let calls: Vec<_> = fixture["calls"]
        .as_array()
        .unwrap()
        .iter()
        .map(|call| RpcBatchCall::new(call["method"].as_str().unwrap(), &call["params"]).unwrap())
        .collect();
    for case in fixture["cases"].as_array().unwrap() {
        let shared = case.clone();
        let server = serve(move |sent| answer(&shared, sent)).await;
        let client = client(&server.uri(), case["apiKey"].as_str());
        let mut first_error = case.get("failure");
        for (chain, namespace) in namespaces(&client) {
            let place = format!("{}, {chain}", case["caseId"]);
            let batch = || namespace.batch(calls.clone()).unwrap();
            let results = match batch().send_settled().await {
                Ok(results) => results,
                Err(error) => {
                    assert_error(&place, &error, &case["failure"]);
                    Vec::new()
                }
            };
            let expected = case["settled"].as_array().map_or(&[][..], Vec::as_slice);
            assert_eq!(results.len(), expected.len(), "{place}");
            for (result, expected) in results.iter().zip(expected) {
                match result {
                    Ok(value) => assert_eq!(Some(value), expected.get("value"), "{place}"),
                    Err(error) => assert_error(&place, error, &expected["error"]),
                }
                first_error = first_error.or(expected.get("error"));
            }
            match batch().send().await {
                Ok(values) => {
                    let expected = expected.iter().map(|expected| &expected["value"]);
                    assert!(first_error.is_none(), "{place}: {values:?}");
                    assert!(values.iter().eq(expected), "{place}: {values:?}");
                }
                Err(error) => assert_error(&place, &error, first_error.unwrap()),
            }
        }
        let requests = server.received_requests().await.unwrap().len();
        assert_eq!(requests, 2 * namespaces(&client).len(), "{case}");
    }
}

#[tokio::test]
async fn only_an_answer_with_the_id_of_a_call_fails_alone() {
    let (alone, whole) = ("10 ERPC_INVALID_RESPONSE 30", "ERPC_INVALID_RESPONSE: ");
    let unknown = "ERPC_INVALID_RESPONSE: ERPC returned an unexpected batch response id";
    for (second, solana, bitcoin) in [
        (json!({"id": 2, "error": "text"}), alone, alone),
        (
            json!({"id": 2, "error": {"code": "1", "message": "m"}}),
            alone,
            alone,
        ),
        (json!({"id": 2, "result": 20, "error": []}), alone, alone),
        // Bitcoin Core writes `null` when there is no error.
        (
            json!({"id": 2, "result": 20, "error": null}),
            alone,
            "10 20 30",
        ),
        (json!({"id": "2", "result": 20}), unknown, unknown),
        (json!({"id": null, "result": 20}), whole, whole),
        (json!({"result": 20}), whole, whole),
        (json!(20), whole, whole),
    ] {
        let answer = json!([{"id": 3, "result": 30}, second, {"id": 1, "result": 10}]);
        let server = serve(move |_| ResponseTemplate::new(200).set_body_json(&answer)).await;
        let client = client(&server.uri(), None);
        for (namespace, expected) in [
            (&*client.solana.rpc, solana),
            (&*client.bitcoin.rpc, bitcoin),
        ] {
            // The first batch of a client has the ids 1, 2 and 3.
            let calls = vec![RpcBatchCall::without_params("a"); 3];
            let ended = outcome(namespace.batch(calls).unwrap().send_settled().await);
            assert!(ended.starts_with(expected), "{second}: {ended}");
        }
    }
}

#[tokio::test]
async fn a_failed_call_and_an_answer_to_no_call_end_the_two_ways_differently() {
    let server = serve(|sent| {
        ResponseTemplate::new(200).set_body_json(json!([
            {"id": sent[0]["id"], "error": {"code": -32602, "message": "Invalid param"}},
            {"id": 987_654_321, "result": 1}
        ]))
    })
    .await;
    let client = client(&server.uri(), None);
    let calls = vec![RpcBatchCall::without_params("a")];
    let batch = || client.solana.rpc.batch(calls.clone()).unwrap();
    let error = batch().send().await.unwrap_err();
    assert_eq!(error.to_string(), "Invalid param");
    assert_eq!(
        outcome(batch().send_settled().await),
        "ERPC_INVALID_RESPONSE: ERPC returned an unexpected batch response id"
    );
}

#[tokio::test]
async fn send_settled_refuses_what_send_refuses_before_any_request() {
    let server = serve(|_| ResponseTemplate::new(500)).await;
    let client = client(&server.uri(), None);
    let calls = |count| vec![RpcBatchCall::without_params("a"); count];
    let too_many = "ERPC_INVALID_RESPONSE: A batch may contain at most";
    for (namespace, count, expected) in [
        (&*client.solana.rpc, 257, format!("{too_many} 256 calls")),
        (&*client.bitcoin.rpc, 101, format!("{too_many} 100 calls")),
        (&*client.solana.rpc, 0, String::new()),
        (&*client.solana.leaders, 0, String::new()),
    ] {
        let results = namespace.batch(calls(count)).unwrap().send_settled().await;
        assert_eq!(outcome(results), expected);
    }
    let cancellation = CancellationToken::new();
    cancellation.cancel();
    let options = RequestOptions {
        cancellation: Some(cancellation),
    };
    let batch = client.solana.rpc.batch(calls(1)).unwrap();
    let results = batch.send_settled_with(options).await;
    assert_eq!(outcome(results), "ERPC_ABORTED: ERPC request was aborted");
    assert!(server.received_requests().await.unwrap().is_empty());
}

/// Both ways return a small number as a single call does, and as `json!` writes it.
#[tokio::test]
async fn a_batch_returns_the_value_that_a_single_call_returns() {
    let server = serve(|sent| {
        let answer = |call: &Value| {
            let id = &call["id"];
            format!(r#"{{"jsonrpc":"2.0","id":{id},"result":{{"fee":0.00000141}}}}"#)
        };
        let body = match sent.as_array() {
            Some(calls) => format!("[{}]", answer(&calls[0])),
            None => answer(sent),
        };
        ResponseTemplate::new(200).set_body_raw(body, "application/json")
    })
    .await;
    let client = client(&server.uri(), None);
    let expected = json!({"fee": 1.41e-6});
    for (chain, namespace) in namespaces(&client) {
        let alone: Value = namespace.raw("a", None).send().await.unwrap();
        let batch = || {
            let calls = vec![RpcBatchCall::without_params("a")];
            namespace.batch(calls).unwrap()
        };
        assert_eq!(alone, expected, "{chain}");
        assert_eq!(batch().send().await.unwrap(), [expected.clone()], "{chain}");
        let settled = batch().send_settled().await.unwrap().remove(0);
        assert_eq!(settled.unwrap(), expected, "{chain}");
    }
}
