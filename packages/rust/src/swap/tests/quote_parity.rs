//! Replays the shared quote fixtures and writes the native DEX parity snapshot.

use std::{env, fs, path::Path, time::Duration};

use serde_json::{Map, Value, json};

use super::{
    lookup::lookup_behavior,
    server::{fixed_fixture_clock, fixture_value, push_behavior, start_fixture_server},
};
use crate::{
    dex_catalog::{
        DEX_ALIASES, DEX_CATALOG_AS_OF_DATE, DEX_CATALOG_CONTENT_DIGEST, DEX_CATALOG_VERSION,
        DEX_CHAIN_IDS, DEX_DEPLOYMENTS, DexAlias, DexDeployment, NATIVE_WRAP_DEFINITIONS,
        NativeWrapDefinition, POOL_DEFINITIONS, PoolDefinition,
    },
    swap::{
        errors::SwapResult,
        types::{ExactInputQuoteRequest, ExactInputQuoteResult},
    },
};

fn runtime_dex(deployment: &DexDeployment) -> Value {
    json!({
        "dexDeploymentId": deployment.dex_deployment_id,
        "protocolId": deployment.protocol_id,
        "name": deployment.name,
        "chainId": deployment.chain_id,
        "programAddress": deployment.program_address,
        "adapterKind": deployment.adapter_kind,
        "status": deployment.status,
        "replacedByDexDeploymentId": deployment.replaced_by_dex_deployment_id,
    })
}

fn runtime_pool(pool: &PoolDefinition) -> Value {
    json!({
        "poolDefinitionId": pool.pool_definition_id,
        "dexDeploymentId": pool.dex_deployment_id,
        "chainId": pool.chain_id,
        "address": pool.address,
        "token0DeploymentId": pool.token0_deployment_id,
        "token1DeploymentId": pool.token1_deployment_id,
        "adapter": {
            "kind": pool.adapter.kind,
            "feeNumerator": pool.adapter.fee_numerator,
            "feeDenominator": pool.adapter.fee_denominator,
        },
        "status": pool.status,
        "replacedByPoolDefinitionId": pool.replaced_by_pool_definition_id,
    })
}

fn runtime_wrap(definition: &NativeWrapDefinition) -> Value {
    json!({
        "nativeWrapDefinitionId": definition.native_wrap_definition_id,
        "chainId": definition.chain_id,
        "nativeTokenDeploymentId": definition.native_token_deployment_id,
        "wrappedTokenDeploymentId": definition.wrapped_token_deployment_id,
        "status": definition.status,
    })
}

fn runtime_alias(alias: &DexAlias) -> Value {
    json!({
        "namespace": alias.namespace,
        "name": alias.name,
        "dexDeploymentId": alias.dex_deployment_id,
        "poolDefinitionId": alias.pool_definition_id,
    })
}

fn request_from_fixture(value: &Value) -> ExactInputQuoteRequest {
    serde_json::from_value(value.clone()).expect("fixture request uses the Rust contract shape")
}

fn actual_outcome(result: SwapResult<ExactInputQuoteResult>) -> Value {
    match result {
        Ok(value) => json!({
            "kind": "success",
            "value": serde_json::to_value(value).expect("quote result serializes"),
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

fn expected_outcome(outcome: &Value) -> Value {
    let mut expected = outcome.clone();
    if expected.get("kind").and_then(Value::as_str) != Some("success") {
        return expected;
    }
    let Some(value) = expected.get_mut("value").and_then(Value::as_object_mut) else {
        return expected;
    };
    value.insert(
        "tokenCatalogDigest".to_owned(),
        json!(crate::TOKEN_CATALOG_CONTENT_DIGEST),
    );
    value.insert(
        "dexCatalogDigest".to_owned(),
        json!(DEX_CATALOG_CONTENT_DIGEST),
    );
    expected
}

async fn execute_fixture_case(case: &Value) -> (Value, Vec<Value>) {
    let responses = case
        .get("rpcResponses")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let (endpoint, server) = if responses.is_empty() {
        ("http://127.0.0.1:1".to_owned(), None)
    } else {
        let (endpoint, server) = start_fixture_server(responses).await;
        (endpoint, Some(server))
    };
    let client = crate::ErpcClient::new_with_swap_clock(
        crate::ErpcClientConfig::new("parity")
            .with_endpoint(&endpoint)
            .with_avalanche_endpoint(&endpoint)
            .with_account_endpoint(&endpoint)
            .with_user_endpoint(&endpoint),
        fixed_fixture_clock,
    )
    .expect("fixture client");
    let request = request_from_fixture(case.get("request").expect("fixture request"));
    let result = client.swap.quote_exact_input(request).await;
    let captured = if let Some(server) = server {
        tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .expect("fixture server completed")
            .expect("fixture server task joined")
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
    (actual_outcome(result), trace)
}

fn add_quote_row(
    behavior: &mut Map<String, Value>,
    case_id: &str,
    outcome: &Value,
    trace: &[Value],
) {
    push_behavior(
        behavior,
        "quote",
        json!({
            "caseId": case_id,
            "outcome": outcome,
            "rpcTrace": trace,
        }),
    );
}

fn build_snapshot(behavior: &Map<String, Value>) -> Value {
    let mut chain_ids = Map::new();
    for (name, chain) in DEX_CHAIN_IDS {
        chain_ids.insert((*name).to_owned(), json!(chain));
    }
    json!({
        "snapshotVersion": 1,
        "snapshotKind": "native-runtime",
        "language": "rust",
        "runtime": concat!(
            "Rust compiled-library unit tests (erpc-sdk ",
            env!("CARGO_PKG_VERSION"),
            ")"
        ),
        "metadata": {
            "version": crate::TOKEN_CATALOG_VERSION,
            "asOfDate": crate::TOKEN_CATALOG_AS_OF_DATE,
            "contentDigest": crate::TOKEN_CATALOG_CONTENT_DIGEST,
            "chainIds": chain_ids,
        },
        "dexMetadata": {
            "version": DEX_CATALOG_VERSION,
            "asOfDate": DEX_CATALOG_AS_OF_DATE,
            "contentDigest": DEX_CATALOG_CONTENT_DIGEST,
        },
        "dexDeployments": DEX_DEPLOYMENTS.iter().map(runtime_dex).collect::<Vec<_>>(),
        "poolDefinitions": POOL_DEFINITIONS.iter().map(runtime_pool).collect::<Vec<_>>(),
        "nativeWrapDefinitions": NATIVE_WRAP_DEFINITIONS.iter().map(runtime_wrap).collect::<Vec<_>>(),
        "aliases": DEX_ALIASES.iter().map(runtime_alias).collect::<Vec<_>>(),
        "behavior": behavior,
    })
}

#[tokio::test]
async fn replays_the_shared_quote_cases() {
    let quote_cases = fixture_value("swap-quote-cases.json");
    let mut behavior = lookup_behavior();
    for section in ["validCases", "invalidCases", "rpcCases", "arithmeticCases"] {
        let cases = quote_cases
            .get(section)
            .and_then(Value::as_array)
            .expect("quote fixture section");
        for case in cases {
            if case
                .get("applicability")
                .and_then(Value::as_str)
                .is_some_and(|value| value == "language-local")
            {
                continue;
            }
            let case_id = case
                .get("caseId")
                .and_then(Value::as_str)
                .expect("quote case ID");
            let (actual, trace) = execute_fixture_case(case).await;
            let expected = expected_outcome(case.get("outcome").expect("fixture outcome"));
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
            add_quote_row(&mut behavior, case_id, &actual, &trace);
        }
    }

    let snapshot = build_snapshot(&behavior);
    let Some(output) = env::var_os("ERPC_SDK_DEX_PARITY_OUTPUT") else {
        return;
    };
    let output = Path::new(&output);
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent).expect("parity output directory");
    }
    let mut encoded = serde_json::to_vec_pretty(&snapshot).expect("parity snapshot serializes");
    encoded.push(b'\n');
    fs::write(output, encoded).expect("parity snapshot write");
}
