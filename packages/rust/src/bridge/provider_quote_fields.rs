//! Reads single fields of a provider quote.

use serde_json::Value;

use super::{
    errors::{BridgeErrorCode, BridgeResult, bridge_error},
    request::{is_evm_address, normalize_canonical_uint64, normalize_positive_uint64},
    strict_json::{JsonNode, object_value},
};

pub(super) fn provider_invalid<T>() -> BridgeResult<T> {
    Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse))
}

pub(super) fn provider_string(
    node: &JsonNode,
    key: &str,
    allow_empty: bool,
) -> BridgeResult<String> {
    let value = object_value(node, key)
        .ok_or_else(|| bridge_error(BridgeErrorCode::ProviderInvalidResponse))?;
    let Some(value) = value.as_str() else {
        return provider_invalid();
    };
    if !allow_empty && value.is_empty() {
        return provider_invalid();
    }
    Ok(value.to_owned())
}

pub(super) fn provider_bool(node: &JsonNode, key: &str) -> BridgeResult<bool> {
    let value = object_value(node, key)
        .ok_or_else(|| bridge_error(BridgeErrorCode::ProviderInvalidResponse))?;
    value
        .as_bool()
        .ok_or_else(|| bridge_error(BridgeErrorCode::ProviderInvalidResponse))
}

fn provider_number(node: &JsonNode, key: &str) -> BridgeResult<f64> {
    let value = object_value(node, key)
        .ok_or_else(|| bridge_error(BridgeErrorCode::ProviderInvalidResponse))?;
    let Some(number) = value.as_number() else {
        return provider_invalid();
    };
    let Some(number) = number.as_f64() else {
        return provider_invalid();
    };
    if !number.is_finite() {
        return provider_invalid();
    }
    Ok(number)
}

pub(super) fn provider_integer(node: &JsonNode, key: &str) -> BridgeResult<i64> {
    let number = provider_number(node, key)?;
    if let Some(value) = object_value(node, key)
        .and_then(Value::as_number)
        .and_then(serde_json::Number::as_i64)
    {
        return Ok(value);
    }
    if let Some(value) = object_value(node, key)
        .and_then(Value::as_number)
        .and_then(serde_json::Number::as_u64)
    {
        return i64::try_from(value)
            .map_err(|_| bridge_error(BridgeErrorCode::ProviderInvalidResponse));
    }
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation)]
    {
        if number.fract() != 0.0 || number < i64::MIN as f64 || number > i64::MAX as f64 {
            return provider_invalid();
        }
        Ok(number as i64)
    }
}

pub(super) fn provider_address(node: &JsonNode, key: &str, expected: &str) -> BridgeResult<String> {
    let value = provider_string(node, key, false)?;
    let matches = if is_evm_address(expected) {
        is_evm_address(&value) && value.eq_ignore_ascii_case(expected)
    } else {
        value == expected
    };
    if !matches {
        return provider_invalid();
    }
    if is_evm_address(&value) {
        Ok(format!("0x{}", &value[2..].to_ascii_lowercase()))
    } else {
        Ok(value)
    }
}

pub(super) fn provider_uint64(
    node: &JsonNode,
    key: &str,
    positive: bool,
) -> BridgeResult<(String, u64)> {
    let value = provider_string(node, key, false)?;
    if positive {
        normalize_positive_uint64(&value, BridgeErrorCode::ProviderInvalidResponse)
    } else {
        normalize_canonical_uint64(&value, BridgeErrorCode::ProviderInvalidResponse)
    }
}

pub(super) fn provider_token(
    node: &JsonNode,
    expected_address: &str,
    expected_standard: &str,
    expected_chain_id: i64,
    expected_wormhole_chain_id: i64,
    expected_mint: &str,
    expected_name: &str,
) -> BridgeResult<()> {
    if !matches!(node.value, Value::Object(_)) {
        return provider_invalid();
    }
    provider_address(node, "contract", expected_address)?;
    let mint = provider_string(node, "mint", true)?;
    if mint != expected_mint {
        return provider_invalid();
    }
    provider_address(node, "realOriginContractAddress", expected_address)?;
    if provider_string(node, "name", false)? != expected_name {
        return provider_invalid();
    }
    if provider_string(node, "standard", false)? != expected_standard {
        return provider_invalid();
    }
    if provider_integer(node, "chainId")? != expected_chain_id
        || provider_integer(node, "wChainId")? != expected_wormhole_chain_id
        || provider_integer(node, "realOriginChainId")? != expected_wormhole_chain_id
        || provider_integer(node, "decimals")? != 6
    {
        return provider_invalid();
    }
    Ok(())
}
