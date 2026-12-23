//! Reading response JSON strictly.

use serde::de::{DeserializeOwned, IgnoredAny};
use serde_json::Value;

use super::types::JsonRpcId;
use crate::{Result, error::invalid_response};

const SERDE_PRIVATE_NUMBER_KEY: &str = "$serde_json::private::Number";
const SERDE_PRIVATE_RAW_VALUE_KEY: &str = "$serde_json::private::RawValue";

/// Deserializes a complete JSON document after rejecting serde's private
/// serializer object keys at their original wire boundary.
pub(crate) fn decode_json<T: DeserializeOwned>(text: &str) -> Result<T> {
    serde_json::from_str::<IgnoredAny>(text)
        .map_err(|_| invalid_response("ERPC returned malformed JSON"))?;
    reject_serde_private_keys(text)?;
    serde_json::from_str(text).map_err(|_| invalid_response("ERPC returned malformed JSON"))
}

pub(crate) fn parse_json_rpc_id(value: &Value) -> Result<JsonRpcId> {
    match value {
        Value::Number(number) => number
            .as_u64()
            .map(JsonRpcId::Number)
            .ok_or_else(|| invalid_response("ERPC returned an invalid response id")),
        Value::String(value) => Ok(JsonRpcId::String(value.clone())),
        _ => Err(invalid_response("ERPC returned an invalid response id")),
    }
}

fn reject_serde_private_keys(text: &str) -> Result<()> {
    let bytes = text.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'"' {
            index += 1;
            continue;
        }
        let start = index;
        index += 1;
        let mut escaped = false;
        let mut closed = false;
        while index < bytes.len() {
            let byte = bytes[index];
            index += 1;
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                closed = true;
                break;
            }
        }
        if !closed {
            return Err(invalid_response("ERPC returned malformed JSON"));
        }
        let mut next = index;
        while next < bytes.len() && is_json_whitespace(bytes[next]) {
            next += 1;
        }
        if next >= bytes.len() || bytes[next] != b':' {
            continue;
        }
        let decoded: String = serde_json::from_str(&text[start..index])
            .map_err(|_| invalid_response("ERPC returned malformed JSON"))?;
        if matches!(
            decoded.as_str(),
            SERDE_PRIVATE_NUMBER_KEY | SERDE_PRIVATE_RAW_VALUE_KEY
        ) {
            return Err(invalid_response(
                "ERPC returned unsupported serializer-private object key",
            ));
        }
    }
    Ok(())
}

const fn is_json_whitespace(byte: u8) -> bool {
    matches!(byte, b' ' | b'\n' | b'\r' | b'\t')
}
