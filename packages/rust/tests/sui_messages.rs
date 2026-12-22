//! The Sui methods that exchange whole messages, driven by the shared vectors.

use std::fmt::Debug;

use erpc_sdk::{
    ErpcClient, ErpcClientConfig, ErpcError, ErpcErrorCode, PendingSuiGrpcWebRequest, Result,
    SUI_GRPC_WEB_CONTENT_TYPE, SUI_GRPC_WEB_METHODS, SuiGrpcWebClient, SuiGrpcWebEndpointConfig,
    sui_rpc_v2::{
        AllowedProposers, Bcs, CheckpointCommitmentKind, CleverError, ExecuteTransactionRequest,
        FieldMask, GetCheckpointRequest, GetCheckpointResponse, GetEpochResponse,
        GetFunctionRequest, GetObjectRequest, GetPackageRequest, GetTransactionRequest, Input,
        ListValue, ProgrammableTransaction, SignatureScheme, Transaction, TransactionKind,
        UserSignature, Value as ProtoValue, VerifySignatureRequest, clever_error,
        get_checkpoint_request, transaction_kind, value,
    },
};
use prost::Message;
use serde_json::Value;
use wiremock::{Mock, MockServer, ResponseTemplate, matchers::method};

const VECTORS: &str = include_str!("../../../registry/fixtures/sui-rpc-v2-vectors.json");
const OK: &[u8] = b"grpc-status: 0\r\n";

fn vectors() -> Value {
    serde_json::from_str(VECTORS).unwrap()
}

fn bytes(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&hex[index..index + 2], 16).unwrap())
        .collect()
}

/// The encoded messages of one side of a method, in vector order.
fn payloads(vectors: &Value, path: &str, side: &str) -> Vec<Vec<u8>> {
    let cases = vectors["cases"].as_array().unwrap().iter();
    let payloads: Vec<_> = cases
        .filter(|case| case["wireOperation"] == path && case["side"] == side)
        .map(|case| bytes(case["hex"].as_str().unwrap()))
        .collect();
    assert!(!payloads.is_empty(), "{path} has no {side}");
    payloads
}

fn decoded<T: Message + Default>(hex: &str) -> T {
    T::decode(bytes(hex).as_slice()).unwrap()
}

fn frame(marker: u8, payload: &[u8]) -> Vec<u8> {
    let length = u32::try_from(payload.len()).unwrap().to_be_bytes();
    [&[marker], length.as_slice(), payload].concat()
}

async fn answer(response: ResponseTemplate, body: Vec<u8>) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(response.set_body_raw(body, SUI_GRPC_WEB_CONTENT_TYPE))
        .mount(&server)
        .await;
    server
}

async fn answer_message(payload: &[u8]) -> MockServer {
    let body = [frame(0, payload), frame(0x80, OK)].concat();
    answer(ResponseTemplate::new(200), body).await
}

fn hosted(server: &MockServer) -> SuiGrpcWebClient {
    let config = ErpcClientConfig::new("sui-key")
        .with_header("x-tenant", " tenant-secret ")
        .with_sui_endpoint(server.uri());
    ErpcClient::new(config).unwrap().sui.grpc
}

fn transaction_request() -> GetTransactionRequest {
    GetTransactionRequest {
        digest: Some("a".to_owned()),
        ..Default::default()
    }
}

type Method<Q, R> = fn(&SuiGrpcWebClient, &Q) -> Result<PendingSuiGrpcWebRequest<R>>;

fn round_trip<T: Message + Default>(payload: &[u8]) -> T {
    let message = T::decode(payload).unwrap();
    // A field the type does not have would be missing here.
    assert_eq!(message.encode_to_vec(), payload);
    message
}

async fn check<Q, R>(vectors: &Value, path: &str, call: Method<Q, R>)
where
    Q: Message + Default,
    R: Message + Default + Debug + PartialEq,
{
    let requests = payloads(vectors, path, "request");
    let responses = payloads(vectors, path, "response");
    let typed_requests: Vec<Q> = requests.iter().map(|case| round_trip(case)).collect();
    let typed_responses: Vec<R> = responses.iter().map(|case| round_trip(case)).collect();

    let server = answer_message(&responses[0]).await;
    let pending = call(&hosted(&server), &typed_requests[0]).unwrap();
    assert!(server.received_requests().await.unwrap().is_empty());
    assert_eq!(pending.send().await.unwrap(), typed_responses[0], "{path}");

    let sent = server.received_requests().await.unwrap();
    assert_eq!(sent.len(), 1, "{path}");
    assert_eq!(sent[0].url.path(), path);
    assert_eq!(sent[0].body, frame(0, &requests[0]), "{path}");
}

macro_rules! check_methods {
    ($vectors:ident $($name:ident)*) => {{
        let methods = $vectors["methods"].as_array().unwrap();
        let mut paths = methods.iter().map(|method| method["wireOperation"].as_str().unwrap());
        $(check(&$vectors, paths.next().unwrap(), SuiGrpcWebClient::$name).await;)*
        assert_eq!(paths.next(), None);
    }};
}

#[tokio::test]
async fn every_method_posts_its_message_once_and_returns_the_whole_response() {
    let vectors = vectors();
    check_methods!(vectors
        get_checkpoint get_epoch get_object_with_read_mask get_transaction get_datatype
        get_function get_package list_package_versions lookup_name reverse_lookup_name
        verify_signature get_coin_info list_balances list_dynamic_fields list_owned_objects
        execute_transaction simulate_transaction
    );
}

#[test]
fn the_vector_values_land_in_their_fields() {
    let vectors = vectors();
    let first = |path: &str, side: &str| payloads(&vectors, path, side).swap_remove(0);

    let path = "/sui.rpc.v2.LedgerService/GetCheckpoint";
    let request = GetCheckpointRequest::decode(first(path, "request").as_slice()).unwrap();
    let expected = GetCheckpointRequest {
        read_mask: Some(FieldMask {
            paths: vec!["paths-2".to_owned(), "paths-3".to_owned()],
        }),
        checkpoint_id: Some(get_checkpoint_request::CheckpointId::SequenceNumber(
            9_007_199_254_740_994,
        )),
    };
    assert_eq!(request, expected);

    let response = GetCheckpointResponse::decode(first(path, "response").as_slice()).unwrap();
    let checkpoint = response.checkpoint.unwrap();
    assert_eq!(checkpoint.sequence_number, Some(u64::MAX));
    let summary = checkpoint.summary.unwrap();
    assert_eq!(summary.bcs.unwrap().value, Some(vec![0, 255, 8]));
    let timestamp = summary.timestamp.unwrap();
    assert_eq!(
        (timestamp.seconds, timestamp.nanos),
        (-9_007_199_254_741_012, -20)
    );
    assert_eq!(
        summary.commitments[0].kind(),
        CheckpointCommitmentKind::CheckpointArtifacts
    );

    let response = first("/sui.rpc.v2.LedgerService/GetEpoch", "response");
    let response = GetEpochResponse::decode(response.as_slice()).unwrap();
    let validators = response.epoch.unwrap().system_state.unwrap().validators;
    let at_risk = validators.unwrap().at_risk_validators;
    assert_eq!(at_risk["first"], u64::MAX);
    assert_eq!(at_risk["second"], 9_007_199_254_741_394);

    let request = first(
        "/sui.rpc.v2.SignatureVerificationService/VerifySignature",
        "request",
    );
    let request = VerifySignatureRequest::decode(request.as_slice()).unwrap();
    assert_eq!(
        request.signature.unwrap().scheme(),
        SignatureScheme::Mldsa65
    );
}

#[test]
fn the_method_list_names_the_19_documented_paths_once() {
    let vectors = vectors();
    let methods = vectors["methods"].as_array().unwrap().iter();
    let documented = methods.map(|method| method["wireOperation"].as_str().unwrap());
    let rest: Vec<_> = documented
        .filter(|path| !SUI_GRPC_WEB_METHODS[..3].contains(path))
        .collect();
    assert_eq!(SUI_GRPC_WEB_METHODS[3..], rest);
    assert_eq!(SUI_GRPC_WEB_METHODS.len(), 19);
}

#[test]
fn messages_follow_the_protobuf_wire_rules() {
    let paths = |hex| decoded::<FieldMask>(hex).paths;
    assert_eq!(paths("0a01612801"), ["a"], "skips an unknown field");
    let proposers = |hex| decoded::<AllowedProposers>(hex).proposers;
    assert_eq!(proposers("10011002"), [1, 2], "reads single numbers");
    assert_eq!(proposers("12020102"), [1, 2], "reads packed numbers");
    assert_eq!(
        decoded::<CleverError>("2a01613201ff").value,
        Some(clever_error::Value::Raw(vec![255])),
        "keeps the last member of a oneof"
    );
    let merged: GetTransactionRequest = decoded("12030a016112030a0162");
    assert_eq!(
        merged.read_mask.unwrap().paths,
        ["a", "b"],
        "merges a message sent in two parts"
    );
    assert_eq!(
        decoded::<UserSignature>("10e707").scheme,
        Some(999),
        "keeps an unknown enum number"
    );
}

/// A function whose parameter type is nested until the message has `depth` levels.
fn nested_function(depth: usize) -> Vec<u8> {
    let wrap = |tag: u32, payload: &[u8]| {
        let mut field = Vec::new();
        prost::encoding::bytes::encode(tag, &payload.to_vec(), &mut field);
        field
    };
    let body = (3..depth).fold(Vec::new(), |inner, _| wrap(3, &inner));
    wrap(1, &wrap(8, &wrap(2, &body)))
}

#[tokio::test]
async fn malformed_and_too_deep_messages_are_invalid_responses() {
    let server = answer_message(&nested_function(100)).await;
    let pending = hosted(&server)
        .get_function(&GetFunctionRequest::default())
        .unwrap();
    assert!(pending.send().await.unwrap().function.is_some());

    for (name, payload) in [
        ("truncated length", bytes("0aff")),
        ("wrong wire type", bytes("0801")),
        ("not UTF-8", bytes("0a030a01ff")),
        ("101 levels", nested_function(101)),
    ] {
        let server = answer_message(&payload).await;
        let pending = hosted(&server)
            .get_function(&GetFunctionRequest::default())
            .unwrap();
        let error = pending.send().await.unwrap_err();
        assert_eq!(error.code(), ErpcErrorCode::InvalidResponse, "{name}");
    }
}

#[tokio::test]
async fn a_response_that_would_fill_more_than_256_mib_is_refused_before_decoding() {
    let wrap = |field, content: &Vec<u8>| {
        let mut payload = Vec::new();
        prost::encoding::bytes::encode(field, content, &mut payload);
        payload
    };
    // An empty transaction, a JSON object with one member, and a module with one
    // empty datatype and one empty function.
    let transactions = wrap(1, &bytes("3200").repeat(200_000));
    let objects = wrap(
        1,
        &wrap(100, &wrap(6, &bytes("0a042a020a00").repeat(500_000))),
    );
    let modules = wrap(1, &bytes("22041a002200").repeat(250_000));

    let refused = |error: ErpcError| assert_eq!(error.code(), ErpcErrorCode::InvalidResponse);
    let server = answer_message(&transactions).await;
    let pending = hosted(&server).get_checkpoint(&GetCheckpointRequest::default());
    refused(pending.unwrap().send().await.unwrap_err());
    let server = answer_message(&objects).await;
    let pending = hosted(&server).get_object_with_read_mask(&GetObjectRequest::default());
    refused(pending.unwrap().send().await.unwrap_err());
    let server = answer_message(&modules).await;
    let pending = hosted(&server).get_package(&GetPackageRequest::default());
    refused(pending.unwrap().send().await.unwrap_err());
}

#[tokio::test]
async fn a_request_over_1_mib_is_refused_before_sending() {
    let server = answer_message(&[]).await;
    let request = ExecuteTransactionRequest {
        transaction: Some(Transaction {
            bcs: Some(Bcs {
                value: Some(vec![0; 1_048_576]),
                ..Default::default()
            }),
            ..Default::default()
        }),
        ..Default::default()
    };
    let error = hosted(&server).execute_transaction(&request).err().unwrap();
    assert_eq!(error.code(), ErpcErrorCode::Config);
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn a_request_nested_over_100_levels_is_refused_before_sending() {
    let server = answer_message(&[]).await;
    let request = |lists: usize| {
        let literal = (0..lists).fold(ProtoValue::default(), |inner, _| ProtoValue {
            kind: Some(value::Kind::ListValue(ListValue {
                values: vec![inner],
            })),
        });
        let input = Input {
            literal: Some(literal),
            ..Default::default()
        };
        // The literal is five levels down, and every list adds two.
        let transaction = ProgrammableTransaction {
            inputs: vec![input],
            ..Default::default()
        };
        let kind = transaction_kind::Data::ProgrammableTransaction(transaction);
        ExecuteTransactionRequest {
            transaction: Some(Transaction {
                kind: Some(TransactionKind {
                    data: Some(kind),
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        }
    };
    let grpc = hosted(&server);
    assert!(grpc.execute_transaction(&request(47)).is_ok());
    let error = grpc.execute_transaction(&request(48)).err().unwrap();
    assert_eq!(error.code(), ErpcErrorCode::Config);
}

#[tokio::test]
async fn a_refused_call_raises_the_server_error_once_without_a_credential() {
    const MESSAGE: &str = "no%20object for sui-key, tenant-secret%20or%20%E2%9C%93";
    let trailer = frame(
        0x80,
        format!("grpc-status: 5\r\ngrpc-message: {MESSAGE}\r\n").as_bytes(),
    );
    let ok = || ResponseTemplate::new(200);
    let headers = ok()
        .insert_header("grpc-status", "5")
        .insert_header("grpc-message", MESSAGE);
    for (name, response, body) in [
        (
            "trailer after a message",
            ok(),
            [frame(0, &[]), trailer.clone()].concat(),
        ),
        ("trailer alone", ok(), trailer),
        ("HTTP headers", headers, Vec::new()),
    ] {
        let server = answer(response, body).await;
        let grpc = hosted(&server);
        let transaction = grpc.get_transaction(&transaction_request()).unwrap();
        for error in [
            transaction.send().await.unwrap_err(),
            grpc.get_service_info().send().await.unwrap_err(),
            grpc.get_object("0x5", None)
                .unwrap()
                .send()
                .await
                .unwrap_err(),
            grpc.get_balance("0x5", "0x2::sui::SUI")
                .unwrap()
                .send()
                .await
                .unwrap_err(),
        ] {
            let ErpcError::JsonRpc {
                code,
                message,
                data,
            } = error
            else {
                panic!("{name}: {error:?}");
            };
            assert_eq!((code, data), (5, None), "{name}");
            assert_eq!(
                message, "no object for [REDACTED], [REDACTED] or ✓",
                "{name}"
            );
        }
        assert_eq!(server.received_requests().await.unwrap().len(), 4, "{name}");
    }
}

#[tokio::test]
async fn a_server_error_over_8_kib_in_the_http_headers_is_refused() {
    let headers = ResponseTemplate::new(200)
        .insert_header("grpc-status", "5")
        .insert_header("grpc-message", "a".repeat(8193).as_str());
    let server = answer(headers, Vec::new()).await;
    let pending = hosted(&server).get_transaction(&transaction_request());
    let error = pending.unwrap().send().await.unwrap_err();
    assert_eq!(error.code(), ErpcErrorCode::InvalidResponse);
}

#[tokio::test]
async fn a_direct_endpoint_error_hides_its_url_and_header_values() {
    let trailer =
        b"grpc-status: 16\r\ngrpc-message: 100% path-secret query-secret header-secret\r\n";
    let server = answer(ResponseTemplate::new(200), frame(0x80, trailer)).await;
    let endpoint = format!("{}/path-secret?token=query-secret", server.uri());
    let endpoint = SuiGrpcWebEndpointConfig::new(endpoint).with_header("x-token", "header-secret");
    let client = ErpcClient::new(ErpcClientConfig::for_rpc().with_sui_grpc_web(endpoint)).unwrap();
    let pending = client.sui.grpc.get_transaction(&transaction_request());
    let error = pending.unwrap().send().await.unwrap_err();
    assert_eq!(error.code(), ErpcErrorCode::Rpc);
    assert_eq!(
        error.to_string(),
        "100% [REDACTED] [REDACTED] [REDACTED]",
        "a message that is not percent-encoded stays as sent"
    );
}

#[tokio::test]
async fn a_status_that_is_not_a_grpc_number_is_an_invalid_response() {
    for status in ["", "05", "-1", "x", "1234567890"] {
        let trailer = format!("grpc-status: {status}\r\n");
        let server = answer(ResponseTemplate::new(200), frame(0x80, trailer.as_bytes())).await;
        let pending = hosted(&server).get_transaction(&transaction_request());
        let error = pending.unwrap().send().await.unwrap_err();
        assert_eq!(error.code(), ErpcErrorCode::InvalidResponse, "{status}");
    }
}

#[tokio::test]
async fn a_transaction_is_sent_once_when_the_endpoint_answers_502() {
    let server = answer(ResponseTemplate::new(502), Vec::new()).await;
    let pending = hosted(&server).execute_transaction(&ExecuteTransactionRequest::default());
    let error = pending.unwrap().send().await.unwrap_err();
    assert!(matches!(error, ErpcError::Http { status: 502 }));
    assert_eq!(server.received_requests().await.unwrap().len(), 1);
}
