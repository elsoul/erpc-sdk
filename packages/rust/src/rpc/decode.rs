//! Reading response JSON strictly.

use std::borrow::Cow;

use serde::de::{DeserializeOwned, IgnoredAny};
use serde_json::Value;

use super::types::JsonRpcId;
use crate::{Result, error::invalid_response};

const SERDE_PRIVATE_KEY_START: &str = "$serde_json::private::";
const SERDE_PRIVATE_NUMBER_KEY: &str = "$serde_json::private::Number";
const SERDE_PRIVATE_RAW_VALUE_KEY: &str = "$serde_json::private::RawValue";

/// Deserializes a complete JSON document, and rejects serde's private
/// serializer object keys at their original wire boundary.
pub(crate) fn decode_json<T: DeserializeOwned>(text: &str) -> Result<T> {
    let value = serde_json::from_str(text);
    // A private key is in the text as it is, or behind an escape. An answer that
    // has neither, which is nearly every answer, is read only once.
    if value.is_err() || text.contains('\\') || text.contains(SERDE_PRIVATE_KEY_START) {
        serde_json::from_str::<IgnoredAny>(text)
            .map_err(|_| invalid_response("ERPC returned malformed JSON"))?;
        reject_serde_private_keys(text)?;
    }
    value.map_err(|_| invalid_response("ERPC returned malformed JSON"))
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
        let mut has_escape = false;
        let mut escaped = false;
        let mut closed = false;
        while index < bytes.len() {
            let byte = bytes[index];
            index += 1;
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                has_escape = true;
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
        let key = if has_escape {
            serde_json::from_str(&text[start..index])
                .map_err(|_| invalid_response("ERPC returned malformed JSON"))?
        } else {
            Cow::Borrowed(&text[start + 1..index - 1])
        };
        if matches!(
            &*key,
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
