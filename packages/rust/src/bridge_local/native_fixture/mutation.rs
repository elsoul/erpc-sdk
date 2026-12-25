//! Applies the change a fixture case asks for to a quote or to a response.

use serde_json::{Map, Value, json};

use crate::{bridge::MayanSwiftV2Quote, shared::encoding::encode_base64};

pub(super) fn set_path(root: &mut Value, path: &str, value: Value) {
    let parts = path
        .split('.')
        .flat_map(|part| {
            let mut output = Vec::new();
            let mut start = 0;
            for (index, character) in part.char_indices() {
                if character == '[' {
                    if start < index {
                        output.push(part[start..index].to_owned());
                    }
                    let end = part[index + 1..]
                        .find(']')
                        .map(|offset| index + 1 + offset)
                        .expect("fixture mutation index");
                    output.push(part[index + 1..end].to_owned());
                    start = end + 1;
                }
            }
            if start < part.len() {
                output.push(part[start..].to_owned());
            }
            output
        })
        .collect::<Vec<_>>();
    assert!(!parts.is_empty(), "fixture mutation path");
    let mut cursor = root;
    for part in &parts[..parts.len() - 1] {
        if let Ok(index) = part.parse::<usize>() {
            cursor = cursor
                .as_array_mut()
                .expect("fixture mutation array")
                .get_mut(index)
                .expect("fixture mutation index");
        } else {
            cursor = cursor
                .as_object_mut()
                .expect("fixture mutation object")
                .get_mut(part)
                .expect("fixture mutation key");
        }
    }
    let leaf = parts.last().expect("fixture mutation leaf");
    if let Ok(index) = leaf.parse::<usize>() {
        cursor.as_array_mut().expect("fixture mutation leaf array")[index] = value;
    } else {
        cursor
            .as_object_mut()
            .expect("fixture mutation leaf object")
            .insert(leaf.clone(), value);
    }
}

pub(super) fn mutation<'a>(case: &'a Value, kind: &str) -> Option<&'a Map<String, Value>> {
    case.get("mutation")
        .and_then(Value::as_object)
        .filter(|value| value.get("kind").and_then(Value::as_str) == Some(kind))
}

pub(super) fn quote_for_case(fixture: &Value, case: &Value) -> MayanSwiftV2Quote {
    let quote_id = case["quoteId"].as_str().expect("fixture quote ID");
    let mut quote = fixture["quotes"]
        .as_array()
        .expect("fixture quotes")
        .iter()
        .find(|entry| entry["quoteId"].as_str() == Some(quote_id))
        .and_then(|entry| entry.get("normalizedQuote"))
        .cloned()
        .map(|value| serde_json::from_value(value).expect("fixture normalized quote"))
        .expect("fixture quote");
    let Some(mutation) = case.get("mutation").and_then(Value::as_object) else {
        return quote;
    };
    match mutation.get("kind").and_then(Value::as_str) {
        Some("quote-normalized-set") => {
            let value = mutation
                .get("value")
                .cloned()
                .expect("quote mutation value");
            match mutation.get("path").and_then(Value::as_str) {
                Some("destinationTokenDeploymentId") => {
                    quote.destination_token_deployment_id = value
                        .as_str()
                        .expect("normalized quote mutation string")
                        .to_owned();
                }
                Some("sourceSwap.required") => {
                    quote.source_swap.required =
                        value.as_bool().expect("normalized quote mutation bool");
                }
                Some("providerSignature") => {
                    quote.provider_signature = value
                        .as_str()
                        .expect("normalized quote mutation signature")
                        .to_owned();
                }
                Some("sourceSwap.providerMinimumAmount") => {
                    quote.source_swap.provider_minimum_amount = value
                        .as_str()
                        .expect("normalized quote mutation provider minimum")
                        .to_owned();
                }
                Some("slippageBps") => {
                    quote.slippage_bps =
                        value.as_u64().expect("normalized quote mutation slippage");
                }
                Some("minimumAmountOut") => {
                    quote.minimum_amount_out = value
                        .as_str()
                        .expect("normalized quote mutation minimum")
                        .to_owned();
                }
                Some("rawSignedQuoteJson") => {
                    quote.raw_signed_quote_json = value
                        .as_str()
                        .expect("normalized quote mutation raw JSON")
                        .to_owned();
                }
                path => panic!("unsupported normalized quote mutation {path:?}"),
            }
        }
        Some("quote-raw-set") => {
            let mut raw: Value =
                serde_json::from_str(&quote.raw_signed_quote_json).expect("raw quote JSON");
            set_path(
                &mut raw,
                mutation
                    .get("path")
                    .and_then(Value::as_str)
                    .expect("raw quote mutation path"),
                mutation
                    .get("value")
                    .cloned()
                    .expect("raw quote mutation value"),
            );
            quote.raw_signed_quote_json =
                serde_json::to_string(&raw).expect("raw quote mutation serializes");
        }
        Some(
            "plan-set"
            | "source-swap-response-set"
            | "rpc-response-set"
            | "rpc-envelope-set"
            | "config-set"
            | "boundary"
            | "transport",
        )
        | None => {}
        Some(kind) => panic!("unsupported quote mutation {kind}"),
    }
    quote
}

pub(super) fn mutate_source_body(mock: &Value, case: &Value) -> String {
    let Some(mutation) = mutation(case, "source-swap-response-set") else {
        return mock["response"]["body"]
            .as_str()
            .expect("source response body")
            .to_owned();
    };
    let mut body: Value = serde_json::from_str(
        mock["response"]["body"]
            .as_str()
            .expect("source response body"),
    )
    .expect("source response JSON");
    set_path(
        &mut body,
        mutation["path"].as_str().expect("source mutation path"),
        mutation["value"].clone(),
    );
    serde_json::to_string(&body).expect("source response mutation serializes")
}

fn empty_lookup_table_data() -> String {
    let mut data = vec![0_u8; 56];
    data[0] = 1;
    data[4..12].fill(0xff);
    encode_base64(&data)
}

pub(super) fn mutate_rpc_body(mock: &Value, case: &Value) -> String {
    let original = mock["response"]["body"]
        .as_str()
        .expect("RPC response body");
    let request_body = mock["request"]["body"].as_str().expect("RPC request body");
    // A build for EURC reads accounts twice. A mutation is for the first read, of the lookup tables.
    if request_body.contains("\"dataSlice\"") {
        return original.to_owned();
    }
    let Some(raw_mutation) = case.get("mutation").and_then(Value::as_object) else {
        return original.to_owned();
    };
    let Some(kind) = raw_mutation.get("kind").and_then(Value::as_str) else {
        return original.to_owned();
    };
    if kind != "rpc-response-set" && kind != "rpc-envelope-set" && kind != "boundary" {
        return original.to_owned();
    }
    let request: Value = serde_json::from_str(request_body).expect("RPC request JSON");
    let mut body: Value = serde_json::from_str(original).expect("RPC response JSON");
    if kind == "boundary" {
        if request["method"] != "getMultipleAccounts" {
            return original.to_owned();
        }
        let values = body["result"]["value"]
            .as_array_mut()
            .expect("boundary ALT values");
        let empty = empty_lookup_table_data();
        for value in values {
            if let Some(data) = value["data"].as_array_mut() {
                if let Some(first) = data.first_mut() {
                    *first = Value::String(empty.clone());
                }
            }
        }
        return serde_json::to_string(&body).expect("boundary response serializes");
    }
    let method = request["method"].as_str().expect("RPC method");
    let raw_path = raw_mutation["path"].as_str().expect("RPC mutation path");
    let path = if kind == "rpc-envelope-set" {
        raw_path
    } else if let Some(path) = raw_path.strip_prefix(&format!("{method}.")) {
        path
    } else {
        return original.to_owned();
    };
    if kind == "rpc-envelope-set" {
        match path {
            "id" => body["id"] = raw_mutation["value"].clone(),
            "jsonrpc" | "version" => body["jsonrpc"] = raw_mutation["value"].clone(),
            "depth" => {
                let depth = raw_mutation["value"]
                    .as_str()
                    .and_then(|value| value.parse::<usize>().ok())
                    .expect("RPC depth mutation");
                let mut nested = body["result"].clone();
                for _ in 0..depth {
                    nested = json!({"nested": nested});
                }
                body["result"] = nested;
            }
            "size" => {
                let size = raw_mutation["value"]
                    .as_str()
                    .and_then(|value| value.parse::<usize>().ok())
                    .expect("RPC size mutation");
                body["result"] = Value::String("x".repeat(size));
            }
            other => panic!("unsupported RPC envelope mutation {other}"),
        }
        return serde_json::to_string(&body).expect("RPC envelope mutation serializes");
    }
    if path == "result" {
        body["result"] = raw_mutation["value"].clone();
    } else {
        set_path(
            &mut body["result"],
            path.strip_prefix("result.").unwrap_or(path),
            raw_mutation["value"].clone(),
        );
    }
    serde_json::to_string(&body).expect("RPC response mutation serializes")
}
