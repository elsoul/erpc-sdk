//! What a request that is not sent yet says: to the compiler, and when it is printed.

// Without the warning, this file does not compile.
#![deny(unfulfilled_lint_expectations)]

use std::fmt::Debug;

use erpc_sdk::{ErpcClient, ErpcClientConfig, Result, RpcBatchCall, sui_rpc_v2};
use serde_json::json;

#[test]
fn a_request_that_is_never_sent_is_a_warning() -> Result<()> {
    let erpc = ErpcClient::new(ErpcClientConfig::new("key"))?;
    let calls = vec![RpcBatchCall::new("getSlot", json!([]))?];
    #[expect(unused_must_use)]
    erpc.solana.rpc.send_transaction(json!(["transaction"]))?;
    #[expect(unused_must_use)]
    erpc.solana.rpc.batch(calls)?;
    #[expect(unused_must_use)]
    erpc.tron.wallet().broadcast_hex("00")?;
    #[expect(unused_must_use)]
    erpc.sui
        .grpc
        .execute_transaction(&sui_rpc_v2::ExecuteTransactionRequest::default())?;
    Ok(())
}

/// The result of this request cannot be printed, which does not matter before it is sent.
#[derive(serde::Deserialize)]
struct Unprintable;

#[test]
fn a_printed_request_says_how_to_send_it_and_nothing_that_was_passed() -> Result<()> {
    const VALUE: &str = "a-value-of-the-caller";
    let endpoint = "https://gateway.example/a-path-of-the-caller";
    let config = ErpcClientConfig::new("the-api-key").with_endpoint(endpoint);
    let erpc = ErpcClient::new(config)?;
    let calls = |methods: &[&str]| {
        let calls = methods.iter().map(|name| RpcBatchCall::new(*name, [VALUE]));
        erpc.solana.rpc.batch(calls.collect::<Result<_>>()?)
    };
    let balance = erpc.solana.rpc.get_balance([VALUE])?;
    let raw = erpc
        .near
        .rpc
        .raw::<Unprintable>("new", Some(json!([VALUE])));
    let account = erpc.tron.wallet().get_account(VALUE, None)?;
    let coins = erpc.sui.grpc.get_balance("0x2", VALUE)?;
    let batch = "PendingRpcBatchRequest";
    let printed: [(&dyn Debug, &str, &str); 7] = [
        (&balance, "PendingRpcRequest", r#""getBalance""#),
        (&raw, "PendingRpcRequest", r#""new""#),
        (
            &account,
            "PendingTronHttpRequest",
            r#""/wallet/getaccount""#,
        ),
        (
            &coins,
            "PendingSuiGrpcWebRequest",
            r#""/sui.rpc.v2.StateService/GetBalance""#,
        ),
        (&calls(&["a", "b", "a"])?, batch, r#""a", "b""#),
        (
            &calls(&["a", "b", "a", "c", "d"])?,
            batch,
            r#""a", "b", "c", ..."#,
        ),
        (&calls(&[])?, batch, "it"),
    ];
    for (request, name, methods) in printed {
        let text = format!("<{name}: await .send() to send {methods}>");
        assert_eq!(format!("{request:?}"), text);
    }
    Ok(())
}
