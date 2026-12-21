#![allow(missing_docs)]

use erpc_sdk::{
    BITCOIN_RPC_METHODS, ErpcClient, ErpcClientConfig, ErpcError, ErpcErrorCode, NEAR_RPC_METHODS,
    NearAccessKeyReference, NearBlockId, NearBlockReference, NearChunkReference,
    NearEpochReference, NearFinality, NearTransactionReference, NearWaitUntil, PendingRpcRequest,
    PendingTronHttpRequest, Result, RpcBatchCall, RpcEndpointConfig,
};
use futures_util::{FutureExt, future::BoxFuture};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use wiremock::{Mock, MockServer, Request, ResponseTemplate, matchers::any};

const VECTORS: &str = include_str!("../../../registry/fixtures/documented-rpc-vectors.json");
const KEY: &str = "service-key";
const FINAL: NearBlockReference = NearBlockReference::Finality {
    finality: NearFinality::Final,
};

type Sent = BoxFuture<'static, Result<Value>>;

fn rpc<T>(request: Result<PendingRpcRequest<T>>) -> Sent
where
    T: DeserializeOwned + Serialize + 'static,
{
    async { Ok(serde_json::to_value(request?.send().await?).unwrap()) }.boxed()
}

fn http(request: Result<PendingTronHttpRequest>) -> Sent {
    async { request?.send().await }.boxed()
}

fn transaction() -> NearTransactionReference {
    NearTransactionReference::Hash {
        tx_hash: "transaction-hash".to_owned(),
        sender_account_id: "alice.near".to_owned(),
    }
}

fn access_key() -> NearAccessKeyReference {
    NearAccessKeyReference {
        account_id: "alice.near".to_owned(),
        public_key: "ed25519:key".to_owned(),
    }
}

fn bitcoin(client: &ErpcClient, method: &str, params: &Value) -> Sent {
    macro_rules! call {
        ([$($plain:ident)*] [$($name:ident)*]) => {
            match method {
                $(stringify!($plain) => rpc(Ok(client.bitcoin.rpc.$plain())),)*
                $(stringify!($name) => rpc(client.bitcoin.rpc.$name(params)),)*
                _ => panic!("no Bitcoin method {method}"),
            }
        };
    }
    call!([
        get_chain_tips get_connection_count get_difficulty get_mining_info
    ] [
        decode_raw_transaction decode_script get_block_filter get_block_stats get_chain_tx_stats
        get_mempool_ancestors get_mempool_descendants get_transaction get_tx_out_proof
        get_tx_out_set_info send_raw_transaction test_mempool_accept validate_address verify_chain
        verify_message verify_tx_out_proof
    ])
}

/// Calls one method with the vectors' arguments, or without the optional ones.
fn near(client: &ErpcClient, method: &str, all: bool) -> Sent {
    let near = &client.near.rpc;
    let ids = ["first", "second"];
    let seven = all.then_some(7);
    let text = all.then_some("sample");
    let wait = all.then_some(NearWaitUntil::None);
    let height = all.then_some(NearBlockId::Height(186_000_000));
    let epoch = all.then(|| NearEpochReference::EpochId {
        epoch_id: "epoch-hash".to_owned(),
    });
    let chunk = NearChunkReference::ChunkId {
        chunk_id: "chunk-hash".to_owned(),
    };
    match method {
        "experimental_account_changes" => rpc(near.experimental_account_changes(ids, FINAL)),
        "experimental_all_access_key_changes" => {
            rpc(near.experimental_all_access_key_changes(ids, FINAL))
        }
        "experimental_contract_code_changes" => {
            rpc(near.experimental_contract_code_changes(ids, FINAL))
        }
        "experimental_data_changes" => rpc(near.experimental_data_changes(ids, "sample", FINAL)),
        "experimental_single_access_key_changes" => {
            rpc(near.experimental_single_access_key_changes(&[access_key()], FINAL))
        }
        "experimental_changes_in_block" => rpc(near.experimental_changes_in_block(FINAL)),
        "experimental_genesis_config" => rpc(Ok(near.experimental_genesis_config())),
        "experimental_protocol_config" => rpc(near.experimental_protocol_config(FINAL)),
        "experimental_receipt" => rpc(near.experimental_receipt("sample")),
        "experimental_receipt_to_tx" => {
            rpc(near.experimental_receipt_to_tx("sample", seven, seven, seven))
        }
        "experimental_tx_status" => rpc(near.experimental_tx_status(transaction(), wait)),
        "experimental_validators_ordered" => rpc(near.experimental_validators_ordered(height)),
        "broadcast_tx_async" => rpc(near.broadcast_tx_async("sample")),
        "broadcast_tx_commit" => rpc(near.broadcast_tx_commit("sample")),
        "chunk" => rpc(near.chunk(chunk)),
        "gas_price" => rpc(near.gas_price(height)),
        "network_info" => rpc(Ok(near.network_info())),
        "call_function" => rpc(near.call_function("sample", "sample", "sample", FINAL)),
        "view_access_key" => rpc(near.view_access_key("sample", "sample", FINAL)),
        "view_access_key_list" => rpc(near.view_access_key_list("sample", FINAL, seven, text)),
        "view_code" => rpc(near.view_code("sample", FINAL)),
        "view_state" => {
            rpc(near.view_state("sample", "sample", FINAL, seven, text, all.then_some(true)))
        }
        "send_tx" => rpc(near.send_tx("sample", wait)),
        "tx" => rpc(near.tx(transaction(), wait)),
        "validators" => rpc(near.validators(epoch)),
        _ => panic!("no NEAR method {method}"),
    }
}

fn tron(client: &ErpcClient, path: &str, params: &Value, all: bool) -> Sent {
    let visible = all.then_some(true);
    let (wallet, solidity) = (client.tron.wallet(), client.tron.wallet_solidity());
    match path {
        "/wallet/broadcasthex" => http(wallet.broadcast_hex("sample")),
        "/wallet/broadcasttransaction" => http(wallet.broadcast_transaction(params)),
        "/wallet/estimateenergy" => http(wallet.estimate_energy(params)),
        "/wallet/getaccount" => http(wallet.get_account("sample", visible)),
        "/wallet/getblockbynum" => http(wallet.get_block_by_num(7)),
        "/wallet/getnowblock" => http(wallet.get_now_block(visible)),
        "/wallet/gettransactionbyid" => http(wallet.get_transaction_by_id("sample")),
        "/wallet/gettransactioninfobyid" => http(wallet.get_transaction_info_by_id("sample")),
        "/wallet/triggerconstantcontract" => http(wallet.trigger_constant_contract(params)),
        "/walletsolidity/getaccount" => http(solidity.get_account("sample", visible)),
        "/walletsolidity/getblockbynum" => http(solidity.get_block_by_num(7)),
        "/walletsolidity/getnowblock" => http(solidity.get_now_block(visible)),
        "/walletsolidity/gettransactionbyid" => http(solidity.get_transaction_by_id("sample")),
        "/walletsolidity/gettransactioninfobyid" => {
            http(solidity.get_transaction_info_by_id("sample"))
        }
        _ => panic!("no TRON HTTP method {path}"),
    }
}

fn call(client: &ErpcClient, set: &str, vector: &Value, all: bool) -> Sent {
    let params = &vector[if all { "params" } else { "requiredParams" }];
    let name = vector["publicNames"]["rust"].as_str().unwrap();
    match set {
        "bitcoin-extended" => bitcoin(client, name, params),
        "near-extended" => near(client, name, all),
        _ => tron(
            client,
            vector["wireOperation"].as_str().unwrap(),
            params,
            all,
        ),
    }
}

fn hosted_client(server: &MockServer) -> ErpcClient {
    ErpcClient::new(
        ErpcClientConfig::new(KEY)
            .with_endpoint(server.uri())
            .with_near_endpoint(server.uri())
            .with_tron_endpoint(server.uri()),
    )
    .unwrap()
}

/// Answers with `respond(wire name or path)`, a JSON text that keeps its digits,
/// and batches in reverse order.
async fn answer(respond: impl Fn(&str) -> String + Send + Sync + 'static) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(any())
        .respond_with(move |request: &Request| {
            let body: Value = request.body_json().unwrap();
            let reply = |call: &Value| {
                let result = respond(call["method"].as_str().unwrap());
                format!(
                    r#"{{"jsonrpc":"2.0","id":{},"result":{result}}}"#,
                    call["id"]
                )
            };
            let text = match body.as_array() {
                Some(calls) => {
                    let replies: Vec<_> = calls.iter().rev().map(reply).collect();
                    format!("[{}]", replies.join(","))
                }
                None if body.get("jsonrpc").is_some() => reply(&body),
                None => respond(request.url.path()),
            };
            ResponseTemplate::new(200).set_body_raw(text, "application/json")
        })
        .mount(&server)
        .await;
    server
}

async fn requests(server: &MockServer) -> Vec<Request> {
    server.received_requests().await.unwrap()
}

fn vectors() -> Value {
    serde_json::from_str(VECTORS).unwrap()
}

fn services(vectors: &Value) -> impl Iterator<Item = (&str, &Vec<Value>)> {
    vectors["services"].as_array().unwrap().iter().map(|set| {
        (
            set["methodSetId"].as_str().unwrap(),
            set["methods"].as_array().unwrap(),
        )
    })
}

#[tokio::test]
async fn every_service_method_sends_its_documented_request_once() {
    let vectors = vectors();
    let wire_operations = |index: usize| &vectors["services"][index]["wireOperations"];
    assert_eq!(&json!(BITCOIN_RPC_METHODS), wire_operations(0));
    assert_eq!(&json!(NEAR_RPC_METHODS), wire_operations(1));
    for (set, methods) in services(&vectors) {
        for vector in methods {
            let name = &vector["publicOperation"];
            let result = vector["resultJson"].as_str().unwrap().to_owned();
            let decoded: Value = serde_json::from_str(&result).unwrap();
            let server = answer(move |_| result.clone()).await;
            let client = hosted_client(&server);
            for (sent, (all, params)) in [(true, "params"), (false, "requiredParams")]
                .into_iter()
                .enumerate()
            {
                let result = call(&client, set, vector, all).await.unwrap();
                assert_eq!(result, decoded, "{name}");
                let requests = requests(&server).await;
                assert_eq!(requests.len(), sent + 1, "{name}");
                let request = &requests[sent];
                let body: Value = request.body_json().unwrap();
                if set.starts_with("tron") {
                    assert_eq!(request.url.path(), vector["wireOperation"]);
                    assert_eq!(request.url.query(), Some("api-key=service-key"));
                    assert_eq!(body, vector[params], "{name}");
                } else {
                    assert_eq!(body["method"], vector["wireOperation"]);
                    assert_eq!(body["params"], vector[params], "{name}");
                }
            }
        }
    }
}

#[tokio::test]
async fn a_typed_service_result_of_the_wrong_json_type_is_rejected() {
    let server = answer(|_| r#"{"unexpected":1}"#.to_owned()).await;
    let client = hosted_client(&server);
    let vectors = vectors();
    for (set, methods) in services(&vectors) {
        for vector in methods.iter().filter(|vector| vector["result"] != "json") {
            let error = call(&client, set, vector, true).await.unwrap_err();
            assert_eq!(error.code(), ErpcErrorCode::InvalidResponse, "{vector}");
        }
    }
}

#[tokio::test]
async fn a_near_batch_keeps_call_order_and_its_limit_is_checked_before_any_request() {
    let server = answer(|method| format!("{method:?}")).await;
    let near = hosted_client(&server).near.rpc;
    let names = |count| (0..count).map(|index| format!("method{index}"));
    let calls = |count| names(count).map(RpcBatchCall::without_params).collect();
    let results = near.batch(calls(100)).unwrap().send().await.unwrap();
    assert_eq!(json!(results), json!(names(100).collect::<Vec<_>>()));
    let refused = near.batch(calls(101)).unwrap().send().await;
    assert_eq!(refused.unwrap_err().code(), ErpcErrorCode::InvalidResponse);
    assert_eq!(requests(&server).await.len(), 1);
}

#[tokio::test]
async fn near_batch_errors_hide_the_api_key_and_incomplete_answers_are_refused() {
    let error = json!({"code": -32000, "message": "no service-key", "data": {"service-key": KEY}});
    for (answer, code) in [
        (
            json!([{"jsonrpc": "2.0", "id": 1, "error": error}, {"jsonrpc": "2.0", "id": 2, "result": 1}]),
            ErpcErrorCode::Rpc,
        ),
        (
            json!({"jsonrpc": "2.0", "id": null, "error": error}),
            ErpcErrorCode::Rpc,
        ),
        (
            json!([{"jsonrpc": "2.0", "id": 1, "result": 1}]),
            ErpcErrorCode::InvalidResponse,
        ),
        (
            json!([{"jsonrpc": "2.0", "id": 1, "result": 1}, {"jsonrpc": "2.0", "id": 1, "result": 1}]),
            ErpcErrorCode::InvalidResponse,
        ),
    ] {
        let server = MockServer::start().await;
        Mock::given(any())
            .respond_with(ResponseTemplate::new(200).set_body_json(&answer))
            .mount(&server)
            .await;
        let calls = ["status", "block"].map(RpcBatchCall::without_params);
        let batch = hosted_client(&server).near.rpc.batch(calls.to_vec());
        let error = batch.unwrap().send().await.unwrap_err();
        assert_eq!(error.code(), code, "{answer}");
        assert!(!format!("{error} {error:?}").contains(KEY));
    }
}

#[tokio::test]
async fn every_near_reference_form_has_its_documented_wire_form() {
    fn id(argument: &Value) -> NearBlockId {
        serde_json::from_value(argument.clone()).unwrap()
    }
    let server = answer(|_| "{}".to_owned()).await;
    let near = hosted_client(&server).near.rpc;
    let vectors = vectors();
    let mut sent = 0;
    for (kind, forms) in vectors["nearSelectors"].as_object().unwrap() {
        for form in forms.as_array().unwrap() {
            let argument = &form["argument"];
            let text = |name: &str| argument[name].as_str().unwrap().to_owned();
            let has = |name: &str| argument.get(name).is_some();
            let request = match kind.as_str() {
                "near-access-keys" => {
                    near.experimental_single_access_key_changes(&[access_key()], FINAL)
                }
                "near-block" => {
                    let block = if has("blockId") {
                        NearBlockReference::BlockId {
                            block_id: id(&argument["blockId"]),
                        }
                    } else {
                        serde_json::from_value(argument.clone()).unwrap()
                    };
                    near.view_code("alice.near", block)
                }
                "near-block-id" => near.experimental_validators_ordered(Some(id(argument))),
                "near-chunk" => near.chunk(if has("chunkId") {
                    NearChunkReference::ChunkId {
                        chunk_id: text("chunkId"),
                    }
                } else {
                    NearChunkReference::BlockShard {
                        block_id: id(&argument["blockId"]),
                        shard_id: argument["shardId"].as_u64().unwrap(),
                    }
                }),
                "near-epoch" => near.validators(Some(if has("epochId") {
                    NearEpochReference::EpochId {
                        epoch_id: text("epochId"),
                    }
                } else {
                    NearEpochReference::BlockId {
                        block_id: id(&argument["blockId"]),
                    }
                })),
                "near-transaction" => {
                    let transaction = if has("hash") {
                        transaction()
                    } else {
                        NearTransactionReference::Signed {
                            signed_tx_base64: text("signedTxBase64"),
                        }
                    };
                    near.tx(transaction, None)
                }
                "near-wait-until" => {
                    let wait = match argument.as_str().unwrap() {
                        "NONE" => NearWaitUntil::None,
                        "INCLUDED" => NearWaitUntil::Included,
                        "EXECUTED_OPTIMISTIC" => NearWaitUntil::ExecutedOptimistic,
                        "INCLUDED_FINAL" => NearWaitUntil::IncludedFinal,
                        "EXECUTED" => NearWaitUntil::Executed,
                        "FINAL" => NearWaitUntil::Final,
                        other => panic!("no wait status {other}"),
                    };
                    near.send_tx("c2lnbmVk", Some(wait))
                }
                _ => panic!("no reference type {kind}"),
            };
            request.unwrap().send().await.unwrap();
            let body: Value = requests(&server).await[sent].body_json().unwrap();
            sent += 1;
            for (name, value) in form["params"].as_object().unwrap() {
                assert_eq!(&body["params"][name], value, "{kind} {argument}");
            }
        }
    }
}

#[tokio::test]
async fn tron_http_keeps_every_digit_and_takes_only_json_objects() {
    let server = answer(|_| r#"{"balance":9223372036854775807}"#.to_owned()).await;
    let client = hosted_client(&server);
    let wallet = client.tron.wallet();
    let refused = wallet.estimate_energy(["41"]).err().unwrap();
    assert_eq!(refused.code(), ErpcErrorCode::Config);
    let call = json!({"call_value": 9_223_372_036_854_775_807_u64});
    let request = wallet.trigger_constant_contract(call).unwrap();
    let result = request.send().await.unwrap();
    assert_eq!(result.to_string(), r#"{"balance":9223372036854775807}"#);
    let requests = requests(&server).await;
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].body, br#"{"call_value":9223372036854775807}"#);
}

#[tokio::test]
async fn direct_tron_http_extends_the_path_and_sends_only_its_own_query_and_headers() {
    let server = answer(|_| "{}".to_owned()).await;
    let url = format!("{}/v1/path-secret?token=a%2Fb", server.uri());
    let endpoint = RpcEndpointConfig::new(url).with_header("x-node", "header-secret");
    let config = ErpcClientConfig::new(KEY)
        .with_header("x-global", "global")
        .with_tron_http(endpoint.clone());
    let printed = format!("{config:?}");
    for secret in ["path-secret", "a%2Fb", "header-secret"] {
        assert!(!printed.contains(secret), "leaked: {printed}");
    }
    let keyless = ErpcClientConfig::for_rpc().with_tron_http(endpoint);
    for (sent, config) in [config, keyless].into_iter().enumerate() {
        let client = ErpcClient::new(config).unwrap();
        let solidity = client.tron.wallet_solidity();
        assert_eq!(solidity.endpoint(), format!("{}/", server.uri()));
        let request = solidity.get_now_block(None).unwrap();
        request.send().await.unwrap();
        let request = &requests(&server).await[sent];
        assert_eq!(
            request.url.path(),
            "/v1/path-secret/walletsolidity/getnowblock"
        );
        assert_eq!(request.url.query(), Some("token=a%2Fb"));
        assert_eq!(request.headers["x-node"], "header-secret");
        assert!(!request.headers.contains_key("x-global"));
    }
}

#[tokio::test]
async fn tron_http_stays_unconfigured_without_its_own_url_or_a_hosted_endpoint() {
    let server = answer(|_| "{}".to_owned()).await;
    let direct = |config: ErpcClientConfig| {
        config
            .with_tron_endpoint(server.uri())
            .with_tron_rpc(server.uri())
    };
    for config in [
        direct(ErpcClientConfig::new(KEY)),
        direct(ErpcClientConfig::for_rpc()),
        ErpcClientConfig::for_rpc().with_near_rpc(server.uri()),
    ] {
        let client = ErpcClient::new(config).unwrap();
        assert_eq!(client.tron.wallet().endpoint(), "");
        let request = client.tron.wallet_solidity().get_now_block(None).unwrap();
        let error = request.send().await.unwrap_err();
        assert!(matches!(error, ErpcError::NotConfigured(name) if name == "tron.wallet"));
    }
    assert_eq!(requests(&server).await.len(), 0);
}

#[tokio::test]
async fn tron_http_returns_an_error_answer_as_it_is_and_reports_an_http_failure_once() {
    let server = answer(|_| r#"{"Error":"bad address"}"#.to_owned()).await;
    let client = hosted_client(&server);
    let request = client.tron.wallet().get_account("41", None).unwrap();
    assert_eq!(
        request.send().await.unwrap(),
        json!({"Error": "bad address"})
    );

    let failing = MockServer::start().await;
    Mock::given(any())
        .respond_with(ResponseTemplate::new(502))
        .mount(&failing)
        .await;
    let client = hosted_client(&failing);
    let request = client.tron.wallet().broadcast_hex("00").unwrap();
    let error = request.send().await.unwrap_err();
    assert!(matches!(error, ErpcError::Http { status: 502 }));
    assert_eq!(requests(&failing).await.len(), 1);
}

#[tokio::test]
async fn hosted_near_and_tron_http_do_not_follow_redirects() {
    let destination = answer(|_| "{}".to_owned()).await;
    let server = MockServer::start().await;
    Mock::given(any())
        .respond_with(ResponseTemplate::new(307).insert_header("location", destination.uri()))
        .mount(&server)
        .await;
    let client = hosted_client(&server);
    for sent in [
        rpc(client.near.rpc.send_tx("c2lnbmVk", None)),
        http(client.tron.wallet().broadcast_hex("00")),
    ] {
        let error = sent.await.unwrap_err();
        assert!(matches!(error, ErpcError::Http { status: 307 }));
    }
    assert_eq!(requests(&destination).await.len(), 0);
}
