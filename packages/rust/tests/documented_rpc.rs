#![allow(missing_docs)]

use std::{
    collections::{BTreeSet, HashMap},
    ops::Deref,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use erpc_sdk::{
    ARBITRUM_RPC_METHODS, ARC_RPC_METHODS, AVALANCHE_EXTRA_RPC_METHODS, BASE_RPC_METHODS,
    BSC_RPC_METHODS, ETHEREUM_EXTRA_RPC_METHODS, ErpcClient, ErpcClientConfig, ErpcError,
    ErpcErrorCode, HYPERLIQUID_RPC_METHODS, KAIA_RPC_METHODS, MONAD_RPC_METHODS,
    OPTIMISM_RPC_METHODS, POLYGON_RPC_METHODS, PendingRpcRequest, ROBINHOOD_RPC_METHODS, Result,
    RpcBatchCall, RpcEndpointConfig, RpcNamespace, SONEIUM_RPC_METHODS, TRON_RPC_METHODS,
};
use futures_util::{FutureExt, SinkExt, StreamExt, future::BoxFuture};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        Message,
        handshake::server::{Request as Handshake, Response},
    },
};
use wiremock::{Mock, MockServer, Request, ResponseTemplate};

const VECTORS: &str = include_str!("../../../registry/fixtures/documented-rpc-vectors.json");

type Call = Box<dyn Fn(&[Value]) -> BoxFuture<'static, Result<Value>>>;

/// One chain client: its namespace, public method list and every typed method
/// under its Rust name.
struct Chain {
    namespace: &'static str,
    methods: &'static [&'static str],
    rpc: RpcNamespace,
    calls: Vec<(&'static str, Call)>,
}

fn sent<T>(request: Result<PendingRpcRequest<T>>) -> BoxFuture<'static, Result<Value>>
where
    T: DeserializeOwned + Serialize + 'static,
{
    async { Ok(serde_json::to_value(request?.send().await?).unwrap()) }.boxed()
}

macro_rules! add {
    ($calls:ident $rpc:ident [$($plain:ident)*] [$($name:ident)*]) => {
        $({
            let rpc = $rpc.clone();
            $calls.push((stringify!($plain), Box::new(move |_| sent(Ok(rpc.$plain())))));
        })*
        $({
            let rpc = $rpc.clone();
            $calls.push((stringify!($name), Box::new(move |params| sent(rpc.$name(params)))));
        })*
    };
}

macro_rules! catalog {
    (core $calls:ident $rpc:ident) => {
        add!($calls $rpc [
            eth_block_number eth_chain_id eth_gas_price eth_syncing net_version
        ] [
            eth_call eth_estimate_gas eth_get_balance eth_get_block_by_hash
            eth_get_block_by_number eth_get_block_receipts eth_get_block_transaction_count_by_hash
            eth_get_block_transaction_count_by_number eth_get_code eth_get_logs
            eth_get_storage_at eth_get_transaction_by_block_hash_and_index
            eth_get_transaction_by_block_number_and_index eth_get_transaction_by_hash
            eth_get_transaction_receipt
        ]);
    };
    (client_version $calls:ident $rpc:ident) => {
        add!($calls $rpc [web3_client_version] []);
    };
    (hash $calls:ident $rpc:ident) => {
        add!($calls $rpc [] [web3_sha3]);
    };
    (proof $calls:ident $rpc:ident) => {
        add!($calls $rpc [] [eth_get_proof]);
    };
    (account $calls:ident $rpc:ident) => {
        add!($calls $rpc [eth_max_priority_fee_per_gas] [
            eth_fee_history eth_get_transaction_count eth_send_raw_transaction
        ]);
    };
    (extended $calls:ident $rpc:ident) => {
        add!($calls $rpc [
            eth_accounts eth_base_fee eth_blob_base_fee eth_capabilities eth_new_block_filter
        ] [
            eth_call_many eth_create_access_list eth_get_account eth_get_filter_changes
            eth_get_filter_logs eth_get_raw_transaction_by_hash
            eth_get_transaction_by_sender_and_nonce eth_get_uncle_count_by_block_hash
            eth_get_uncle_count_by_block_number eth_new_filter eth_sign_transaction eth_simulate_v1
            eth_uninstall_filter
        ]);
    };
    (block_trace $calls:ident $rpc:ident) => {
        add!($calls $rpc [] [trace_block trace_transaction]);
    };
    (debug_trace $calls:ident $rpc:ident) => {
        add!($calls $rpc [] [
            debug_trace_block_by_hash debug_trace_block_by_number debug_trace_call
            debug_trace_transaction
        ]);
    };
    (ethereum_extra $calls:ident $rpc:ident) => {
        catalog!(block_trace $calls $rpc);
        catalog!(debug_trace $calls $rpc);
        add!($calls $rpc [debug_get_bad_blocks] [
            debug_get_raw_receipts debug_storage_range_at
            debug_trace_block debug_trace_call_many trace_call trace_call_many trace_filter
            trace_get trace_raw_transaction trace_replay_block_transactions
            trace_replay_transaction
        ]);
    };
    (avalanche_extra $calls:ident $rpc:ident) => {
        catalog!(debug_trace $calls $rpc);
    };
    (peer $calls:ident $rpc:ident) => {
        add!($calls $rpc [net_listening net_peer_count] []);
    };
    (txpool $calls:ident $rpc:ident) => {
        add!($calls $rpc [txpool_inspect txpool_status] []);
    };
    (txpool_content $calls:ident $rpc:ident) => {
        add!($calls $rpc [txpool_content] []);
    };
    (kaia $calls:ident $rpc:ident) => {
        add!($calls $rpc [
            kaia_block_number kaia_chain_id kaia_gas_price kaia_max_priority_fee_per_gas
            kaia_syncing
        ] [
            kaia_call kaia_estimate_gas kaia_fee_history kaia_get_balance kaia_get_block_by_hash
            kaia_get_block_by_number kaia_get_block_transaction_count_by_hash
            kaia_get_block_transaction_count_by_number kaia_get_code kaia_get_proof
            kaia_get_storage_at kaia_get_transaction_by_block_hash_and_index
            kaia_get_transaction_by_block_number_and_index kaia_get_transaction_by_hash
            kaia_get_transaction_count kaia_get_transaction_receipt kaia_send_raw_transaction
        ]);
    };
}

macro_rules! chain {
    ($client:ident.$chain:ident $methods:ident [$($catalog:ident)+]) => {{
        let rpc = &$client.$chain.rpc;
        let mut calls: Vec<(&'static str, Call)> = Vec::new();
        $(catalog!($catalog calls rpc);)+
        Chain {
            namespace: concat!(stringify!($chain), ".rpc"),
            methods: $methods,
            rpc: rpc.deref().clone(),
            calls,
        }
    }};
}

#[rustfmt::skip]
fn chains(client: &ErpcClient) -> Vec<Chain> {
    vec![
        chain!(client.arbitrum ARBITRUM_RPC_METHODS [core client_version hash account proof debug_trace]),
        chain!(client.arc ARC_RPC_METHODS [core client_version hash account proof block_trace debug_trace peer]),
        chain!(client.base BASE_RPC_METHODS [core client_version hash account proof extended peer]),
        chain!(client.bsc BSC_RPC_METHODS [core client_version hash account proof block_trace debug_trace peer txpool txpool_content]),
        chain!(client.hyperliquid HYPERLIQUID_RPC_METHODS [core client_version hash account block_trace debug_trace peer]),
        chain!(client.kaia KAIA_RPC_METHODS [core account proof debug_trace kaia peer txpool txpool_content]),
        chain!(client.monad MONAD_RPC_METHODS [core client_version account debug_trace]),
        chain!(client.optimism OPTIMISM_RPC_METHODS [core client_version hash account proof block_trace debug_trace peer]),
        chain!(client.polygon POLYGON_RPC_METHODS [core client_version hash account proof debug_trace peer txpool txpool_content]),
        chain!(client.robinhood ROBINHOOD_RPC_METHODS [core client_version hash account proof debug_trace]),
        chain!(client.soneium SONEIUM_RPC_METHODS [core client_version hash account proof debug_trace peer]),
        chain!(client.tron TRON_RPC_METHODS [core client_version hash peer]),
    ]
}

fn hosted_client(endpoint: &str) -> ErpcClient {
    ErpcClient::new(
        ErpcClientConfig::new("documented-key")
            .with_endpoint(endpoint)
            .with_avalanche_endpoint(endpoint)
            .with_arbitrum_endpoint(endpoint)
            .with_arc_endpoint(endpoint)
            .with_base_endpoint(endpoint)
            .with_bsc_endpoint(endpoint)
            .with_hyperliquid_endpoint(endpoint)
            .with_kaia_endpoint(endpoint)
            .with_monad_endpoint(endpoint)
            .with_optimism_endpoint(endpoint)
            .with_polygon_endpoint(endpoint)
            .with_robinhood_endpoint(endpoint)
            .with_soneium_endpoint(endpoint)
            .with_tron_endpoint(endpoint),
    )
    .unwrap()
}

/// Answers single calls and, in reverse order, batches.
async fn answer(respond: impl Fn(&Value) -> Value + Send + Sync + 'static) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::method("POST"))
        .respond_with(move |request: &Request| {
            let reply =
                |call: &Value| json!({"jsonrpc": "2.0", "id": call["id"], "result": respond(call)});
            let body: Value = request.body_json().unwrap();
            ResponseTemplate::new(200).set_body_json(match body.as_array() {
                Some(calls) => calls.iter().rev().map(reply).collect(),
                None => reply(&body),
            })
        })
        .mount(&server)
        .await;
    server
}

async fn take_requests(server: &MockServer, seen: &mut usize) -> Vec<Value> {
    let requests = server.received_requests().await.unwrap();
    let new = requests[*seen..]
        .iter()
        .map(|request| request.body_json().unwrap())
        .collect();
    *seen = requests.len();
    new
}

fn vectors() -> Value {
    serde_json::from_str(VECTORS).unwrap()
}

fn by_name(vectors: &Value, name: impl Fn(&Value) -> &Value) -> HashMap<String, Value> {
    let methods = vectors["methods"].as_array().unwrap();
    methods
        .iter()
        .map(|method| (name(method).as_str().unwrap().to_owned(), method.clone()))
        .collect()
}

fn result(vector: &Value) -> Value {
    serde_json::from_str(vector["resultJson"].as_str().unwrap()).unwrap()
}

#[tokio::test]
async fn every_chain_offers_its_documented_methods_and_sends_each_once() {
    assert_sends_each_once(chains, "clients").await;
}

#[tokio::test]
async fn ethereum_and_avalanche_send_each_of_their_other_methods_once_to_their_chain() {
    let paths = assert_sends_each_once(
        |client| {
            vec![
                chain!(client.avalanche AVALANCHE_EXTRA_RPC_METHODS [avalanche_extra]),
                chain!(client.ethereum ETHEREUM_EXTRA_RPC_METHODS [ethereum_extra]),
            ]
        },
        "extras",
    )
    .await;
    assert_eq!(paths, ["/ava/ext/bc/C/rpc", "/eth"]);
}

#[tokio::test]
async fn avalanche_sends_a_native_raw_call_to_the_shared_path() {
    let server = answer(|_| json!("0x1")).await;
    let rpc = hosted_client(&server.uri()).avalanche.rpc;
    let calls = ["eth_chainId", "eth_accounts"].map(RpcBatchCall::without_params);
    rpc.batch(calls.to_vec()).unwrap().send().await.unwrap();
    rpc.raw::<Value>("platform.getHeight", Some(json!({})))
        .send()
        .await
        .unwrap();
    assert_eq!(paths(&server).await, ["/ava", "/ava/ext/bc/C/rpc"]);
}

/// The paths the server has seen, each once and sorted.
async fn paths(server: &MockServer) -> Vec<String> {
    let requests = server.received_requests().await.unwrap();
    let paths: BTreeSet<_> = requests
        .iter()
        .map(|request| request.url.path().to_owned())
        .collect();
    paths.into_iter().collect()
}

async fn assert_sends_each_once(chains: fn(&ErpcClient) -> Vec<Chain>, list: &str) -> Vec<String> {
    let vectors = vectors();
    let by_wire = by_name(&vectors, |method| &method["wireOperation"]);
    let by_rust = by_name(&vectors, |method| &method["publicNames"]["rust"]);
    let server = answer(move |call| result(&by_wire[call["method"].as_str().unwrap()])).await;
    let client = hosted_client(&server.uri());
    let chains = chains(&client);
    let expected = vectors[list].as_array().unwrap();
    assert_eq!(chains.len(), expected.len());
    let mut seen = 0;
    for (chain, expected) in chains.iter().zip(expected) {
        assert_eq!(chain.namespace, expected["namespace"]);
        assert_eq!(json!(chain.methods), expected["wireOperations"]);
        let mut wires = Vec::new();
        for (name, call) in &chain.calls {
            let vector = &by_rust[*name];
            let params = vector["params"].as_array().unwrap();
            let required = usize::try_from(vector["requiredCount"].as_u64().unwrap()).unwrap();
            for params in [&params[..], &params[..required]] {
                assert_eq!(call(params).await.unwrap(), result(vector), "{name}");
                let requests = take_requests(&server, &mut seen).await;
                assert_eq!(requests.len(), 1, "{name}");
                assert_eq!(requests[0]["method"], vector["wireOperation"]);
                assert_eq!(requests[0]["params"], json!(params), "{name}");
            }
            wires.push(vector["wireOperation"].as_str().unwrap());
        }
        wires.sort_unstable();
        assert_eq!(wires, chain.methods, "{}", chain.namespace);
    }
    paths(&server).await
}

#[tokio::test]
async fn a_batch_keeps_call_order_and_its_limit_is_checked_before_any_request() {
    let server = answer(|call| call["params"][0].clone()).await;
    let client = hosted_client(&server.uri());
    let mut seen = 0;
    for (chain, expected) in chains(&client)
        .iter()
        .zip(vectors()["clients"].as_array().unwrap())
    {
        let limit = expected["batchLimit"].as_u64().unwrap();
        let calls = |count: u64| {
            (0..count)
                .map(|index| RpcBatchCall::new("eth_getCode", [index]).unwrap())
                .collect()
        };
        let results = chain.rpc.batch(calls(limit)).unwrap().send().await.unwrap();
        assert_eq!(json!(results), json!((0..limit).collect::<Vec<_>>()));
        assert_eq!(take_requests(&server, &mut seen).await.len(), 1);

        let refused = chain.rpc.batch(calls(limit + 1)).unwrap().send().await;
        assert_eq!(refused.unwrap_err().code(), ErpcErrorCode::InvalidResponse);
        let empty = chain.rpc.batch(Vec::new()).unwrap().send().await;
        assert_eq!(empty.unwrap(), Vec::<Value>::new());
        assert_eq!(take_requests(&server, &mut seen).await.len(), 0);
    }
}

#[tokio::test]
async fn null_for_a_skipped_argument_keeps_the_later_one_in_place() {
    let server = answer(|_| json!("0x")).await;
    let client = hosted_client(&server.uri());
    let transaction = json!({"to": "0xabc"});
    let state_override = json!({"0xabc": {"balance": "0x1"}});
    let params = (&transaction, Value::Null, &state_override);
    let call = client.polygon.rpc.eth_call(params).unwrap();
    assert_eq!(call.send().await.unwrap(), "0x");
    assert_eq!(
        take_requests(&server, &mut 0).await[0]["params"],
        json!([transaction, null, state_override])
    );
}

#[tokio::test]
async fn a_wrong_result_type_is_rejected_by_typed_methods_and_returned_by_raw() {
    fn wrong(vector: &Value) -> Option<Value> {
        match vector["result"].as_str().unwrap() {
            "hex" | "nullable-hex" | "string" => Some(json!(1)),
            "boolean" | "address-list" => Some(json!("0x1")),
            _ => None,
        }
    }
    let vectors = vectors();
    let by_wire = by_name(&vectors, |method| &method["wireOperation"]);
    let by_rust = by_name(&vectors, |method| &method["publicNames"]["rust"]);
    let server = answer(move |call| json!(wrong(&by_wire[call["method"].as_str().unwrap()]))).await;
    let client = hosted_client(&server.uri());
    for chain in chains(&client) {
        for (name, call) in &chain.calls {
            let vector = &by_rust[*name];
            let Some(wrong) = wrong(vector) else { continue };
            let error = call(&[]).await.unwrap_err();
            assert_eq!(error.code(), ErpcErrorCode::InvalidResponse, "{name}");
            let wire = vector["wireOperation"].as_str().unwrap();
            let raw = chain.rpc.raw::<Value>(wire, Some(json!([]))).send().await;
            assert_eq!(raw.unwrap(), wrong, "{name}");
        }
    }
}

#[tokio::test]
async fn hosted_chains_do_not_follow_redirects() {
    let destination = answer(|_| json!("0x1")).await;
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(ResponseTemplate::new(307).insert_header("location", destination.uri()))
        .mount(&server)
        .await;
    let client = hosted_client(&server.uri());
    for chain in chains(&client) {
        let broadcast = chain
            .rpc
            .request::<Value>("eth_sendRawTransaction", ["0x02"]);
        let error = broadcast.unwrap().send().await.unwrap_err();
        assert!(matches!(error, ErpcError::Http { status: 307 }));
    }
    assert!(destination.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn errors_carry_no_spelling_of_a_direct_endpoint_credential() {
    const REVERT: &str =
        "0x08c379a00000000000000000000000000000000000000000000000000000000000000001";
    let whole_batch = Arc::new(AtomicBool::new(false));
    let answer_whole_batch = Arc::clone(&whole_batch);
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(move |request: &Request| {
            let echoes = [
                "alpha+one%2Ftwo",
                "alpha+one/two",
                "alpha%2Bone%2ftwo",
                "bravo%2Fthree",
                "bravo/three",
                "charlie%2Ffour",
                "charlie/four",
                "delta-five",
                "echo-six",
                "fox6",
                "%3Dfox6",
                "%2Ffox6",
                r"\u0026fox6",
                r"\nfox6",
                REVERT,
            ];
            let reply = |id: &Value| {
                json!({"jsonrpc": "2.0", "id": id, "error": {
                    "code": -32000, "message": echoes.join(" "), "data": echoes
                }})
            };
            let body: Value = request.body_json().unwrap();
            ResponseTemplate::new(200).set_body_json(match body.as_array() {
                Some(_) if answer_whole_batch.load(Ordering::Relaxed) => reply(&Value::Null),
                Some(calls) => calls.iter().map(|call| reply(&call["id"])).collect(),
                None => reply(&body["id"]),
            })
        })
        .mount(&server)
        .await;
    let endpoint = RpcEndpointConfig::new(format!(
        "{}/evm/1/alpha+one%2Ftwo?bravo%2Fthree&key=charlie%2Ffour&tag=fox6",
        server.uri()
    ))
    .with_header("authorization", "Token delta-five")
    .with_header("x-node-key", "Bearer echo-six");
    let client = ErpcClient::new(
        ErpcClientConfig::for_rpc()
            .with_avalanche_c_rpc(endpoint.clone())
            .with_bitcoin_rpc(endpoint.clone())
            .with_ethereum_rpc(endpoint.clone())
            .with_near_rpc(endpoint.clone())
            .with_polygon_rpc(endpoint.clone())
            .with_solana_rpc(endpoint.clone())
            .with_tron_rpc(endpoint),
    )
    .unwrap();
    assert_eq!(client.polygon.rpc.endpoint(), format!("{}/", server.uri()));
    let namespaces: [&RpcNamespace; 7] = [
        &client.avalanche.rpc,
        &client.bitcoin.rpc,
        &client.ethereum.rpc,
        &client.near.rpc,
        &client.polygon.rpc,
        &client.solana.rpc,
        &client.tron.rpc,
    ];
    for whole in [false, true] {
        whole_batch.store(whole, Ordering::Relaxed);
        for (index, namespace) in namespaces.into_iter().enumerate() {
            let calls = vec![RpcBatchCall::without_params("a")];
            for error in [
                namespace.raw::<Value>("a", None).send().await.unwrap_err(),
                namespace.batch(calls).unwrap().send().await.unwrap_err(),
            ] {
                assert_eq!(error.code(), ErpcErrorCode::Rpc, "{index}: {error:?}");
                let rendered = format!("{error} {error:?}");
                assert!(rendered.contains(REVERT), "{index} damaged: {rendered}");
                for secret in ["alpha", "bravo", "charlie", "delta", "echo", "fox6"] {
                    assert!(!rendered.contains(secret), "{index} leaked: {rendered}");
                }
            }
        }
    }
}

/// Accepts one connection, answers `eth_subscribe` with one head, and returns
/// the handshake's path and query once the client has closed.
async fn serve_heads(listener: TcpListener) -> String {
    let (stream, _) = listener.accept().await.unwrap();
    let mut target = String::new();
    #[allow(clippy::result_large_err)]
    let mut socket = accept_hdr_async(stream, |request: &Handshake, response: Response| {
        target = request.uri().to_string();
        Ok(response)
    })
    .await
    .unwrap();
    while let Some(Ok(message)) = socket.next().await {
        let Message::Text(text) = message else { break };
        let request: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(request["method"], "eth_subscribe");
        assert_eq!(request["params"], json!(["newHeads"]));
        for reply in [
            json!({"jsonrpc": "2.0", "id": request["id"], "result": "0xsub"}),
            json!({"jsonrpc": "2.0", "method": "eth_subscription", "params": {
                "subscription": "0xsub", "result": {"number": "0x1"}
            }}),
        ] {
            let reply = Message::Text(reply.to_string().into());
            socket.send(reply).await.unwrap();
        }
    }
    target
}

#[tokio::test]
async fn base_subscriptions_use_the_hosted_root_or_the_direct_url_and_close_with_the_client() {
    let default = ErpcClient::new(ErpcClientConfig::new("key")).unwrap();
    assert_eq!(
        default.base.subscriptions().endpoint(),
        "wss://base.erpc.global/"
    );

    for direct in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(serve_heads(listener));
        let (config, target) = if direct {
            let endpoint = RpcEndpointConfig::new("http://node.invalid/rpc")
                .with_websocket_url(format!("ws://{address}/socket?token=a"));
            (
                ErpcClientConfig::for_rpc().with_base_rpc(endpoint),
                "/socket?token=a",
            )
        } else {
            let endpoint = format!("http://{address}");
            (
                ErpcClientConfig::new("base-key").with_base_endpoint(endpoint),
                "/?api-key=base-key",
            )
        };
        let client = ErpcClient::new(config).unwrap();
        let subscriptions = client.base.subscriptions();
        assert_eq!(subscriptions.endpoint(), format!("ws://{address}/"));
        let heads = subscriptions
            .subscribe("newHeads", Vec::new())
            .await
            .unwrap();
        let head: Value = heads.next().await.unwrap();
        assert_eq!(head, json!({"number": "0x1"}));
        client.close().await;
        assert_eq!(server.await.unwrap(), target);
    }

    let http_only = ErpcClientConfig::new("key").with_base_rpc("http://node.invalid/rpc");
    let client = ErpcClient::new(http_only).unwrap();
    let missing = client
        .base
        .subscriptions()
        .subscribe("newHeads", Vec::new());
    assert!(matches!(
        missing.await.err(),
        Some(ErpcError::NotConfigured(namespace)) if namespace == "base.subscriptions"
    ));
}
