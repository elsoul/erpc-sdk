//! Function selectors, hex and ABI words, and the JSON-RPC calls that carry them.

use num_bigint::BigUint;
use serde_json::{Value, json};

use super::{
    errors::{
        SwapExecutionError, SwapExecutionErrorCode, SwapExecutionResult, SwapQuoteError,
        SwapQuoteErrorCode, SwapResult, domain_error, execution_domain_error,
        execution_invalid_simulation,
    },
    types::BlockHeader,
};
use crate::{HttpJsonRpcTransport, RequestOptions};

pub(super) const UINT256_DECIMAL_MAX_LENGTH: usize = 78;
const UINT112_MAX_BITS: u64 = 112;
const UINT32_MAX_BITS: u64 = 32;

pub(super) const FACTORY_GET_PAIR_SELECTOR: &str = "0xe6a43905";
pub(super) const PAIR_FACTORY_SELECTOR: &str = "0xc45a0155";
pub(super) const PAIR_TOKEN0_SELECTOR: &str = "0x0dfe1681";
pub(super) const PAIR_TOKEN1_SELECTOR: &str = "0xd21220a7";
pub(super) const PAIR_GET_RESERVES_SELECTOR: &str = "0x0902f1ac";
pub(super) const ROUTER_GET_AMOUNTS_OUT_SELECTOR: &str = "0xd06ca61f";
pub(super) const ERC20_ALLOWANCE_SELECTOR: &str = "0xdd62ed3e";

pub(super) fn encode_uint256_word(value: &BigUint) -> SwapExecutionResult<String> {
    if value.bits() > 256 {
        return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
    }
    let hex = value.to_str_radix(16);
    Ok(format!("{hex:0>64}"))
}

pub(super) fn encode_execution_address_argument(address: &str) -> SwapExecutionResult<String> {
    if !is_evm_address(address) {
        return execution_invalid_simulation();
    }
    Ok(format!(
        "{}{}",
        "0".repeat(24),
        &address[2..].to_ascii_lowercase()
    ))
}

pub(super) async fn execution_rpc_request(
    transport: &HttpJsonRpcTransport,
    method: &str,
    params: Value,
    options: &RequestOptions,
) -> SwapExecutionResult<Value> {
    rpc_request(transport, method, params, options)
        .await
        .map_err(SwapExecutionError::from)
}

pub(super) fn parse_execution_hex_bytes(value: &Value) -> SwapExecutionResult<String> {
    parse_hex_bytes(value, None, SwapQuoteErrorCode::InvalidPoolState)
        .map_err(|_| SwapExecutionError::Domain(SwapExecutionErrorCode::InvalidSimulation))
}

pub(super) fn parse_execution_address_word(value: &Value) -> SwapExecutionResult<String> {
    let value = parse_execution_hex_bytes_exact(value, 32)?;
    let word = &value[2..];
    if !word[..24].bytes().all(|byte| byte == b'0') {
        return execution_invalid_simulation();
    }
    Ok(format!("0x{}", &word[24..]))
}

fn parse_execution_hex_bytes_exact(
    value: &Value,
    expected_bytes: usize,
) -> SwapExecutionResult<String> {
    parse_hex_bytes(
        value,
        Some(expected_bytes),
        SwapQuoteErrorCode::InvalidPoolState,
    )
    .map_err(|_| SwapExecutionError::Domain(SwapExecutionErrorCode::InvalidSimulation))
}

pub(super) fn parse_execution_uint_word(value: &Value) -> SwapExecutionResult<BigUint> {
    let value = parse_execution_hex_bytes_exact(value, 32)?;
    let parsed = BigUint::parse_bytes(value[2..].as_bytes(), 16).ok_or(
        SwapExecutionError::Domain(SwapExecutionErrorCode::InvalidSimulation),
    )?;
    if parsed.bits() > 256 {
        return execution_invalid_simulation();
    }
    Ok(parsed)
}

pub(super) fn parse_execution_amounts(value: &Value) -> SwapExecutionResult<(BigUint, BigUint)> {
    let value = parse_execution_hex_bytes(value)?;
    let payload = &value[2..];
    // offset, length, and exactly two 32-byte values; trailing words are not
    // accepted because they could change the meaning of the returned array.
    if payload.len() != 64 * 4 {
        return execution_invalid_simulation();
    }
    let offset = BigUint::parse_bytes(payload[..64].as_bytes(), 16).ok_or(
        SwapExecutionError::Domain(SwapExecutionErrorCode::InvalidSimulation),
    )?;
    let length = BigUint::parse_bytes(payload[64..128].as_bytes(), 16).ok_or(
        SwapExecutionError::Domain(SwapExecutionErrorCode::InvalidSimulation),
    )?;
    if offset != BigUint::from(32_u8) || length != BigUint::from(2_u8) {
        return execution_invalid_simulation();
    }
    let amount_in = BigUint::parse_bytes(payload[128..192].as_bytes(), 16).ok_or(
        SwapExecutionError::Domain(SwapExecutionErrorCode::InvalidSimulation),
    )?;
    let amount_out = BigUint::parse_bytes(payload[192..256].as_bytes(), 16).ok_or(
        SwapExecutionError::Domain(SwapExecutionErrorCode::InvalidSimulation),
    )?;
    if amount_in.bits() > 256 || amount_out.bits() > 256 {
        return execution_invalid_simulation();
    }
    Ok((amount_in, amount_out))
}

pub(super) fn parse_execution_block_header(value: &Value) -> SwapExecutionResult<BlockHeader> {
    parse_block_header(value).map_err(SwapExecutionError::from)
}

pub(super) fn ensure_uint256(value: BigUint, code: SwapQuoteErrorCode) -> SwapResult<BigUint> {
    if value.bits() > 256 {
        return domain_error(code);
    }
    Ok(value)
}

pub(super) fn parse_decimal_quantity(
    value: Option<&str>,
    code: SwapQuoteErrorCode,
) -> SwapResult<BigUint> {
    let Some(value) = value else {
        return domain_error(code);
    };
    if value.is_empty()
        || value.len() > UINT256_DECIMAL_MAX_LENGTH
        || !value.bytes().all(|byte| byte.is_ascii_digit())
        || (value.len() > 1 && value.as_bytes()[0] == b'0')
    {
        return domain_error(code);
    }
    let Some(parsed) = BigUint::parse_bytes(value.as_bytes(), 10) else {
        return domain_error(code);
    };
    ensure_uint256(parsed, code)
}

pub(super) fn parse_hex_quantity(value: &Value, code: SwapQuoteErrorCode) -> SwapResult<BigUint> {
    let Some(value) = value.as_str() else {
        return domain_error(code);
    };
    let bytes = value.as_bytes();
    if bytes.len() < 3
        || bytes.len() > 66
        || bytes[0] != b'0'
        || bytes[1] != b'x'
        || !bytes[2..].iter().all(u8::is_ascii_hexdigit)
        || (bytes[2] == b'0' && bytes.len() > 3)
    {
        return domain_error(code);
    }
    let Some(parsed) = BigUint::parse_bytes(&bytes[2..], 16) else {
        return domain_error(code);
    };
    ensure_uint256(parsed, code)
}

pub(super) fn parse_hex_bytes(
    value: &Value,
    expected_bytes: Option<usize>,
    code: SwapQuoteErrorCode,
) -> SwapResult<String> {
    let Some(value) = value.as_str() else {
        return domain_error(code);
    };
    let bytes = value.as_bytes();
    if bytes.len() < 2
        || bytes[0] != b'0'
        || bytes[1] != b'x'
        || !bytes[2..].iter().all(u8::is_ascii_hexdigit)
        || (bytes.len() - 2) % 2 != 0
        || expected_bytes.is_some_and(|expected| bytes.len() != expected * 2 + 2)
    {
        return domain_error(code);
    }
    Ok(value.to_ascii_lowercase())
}

pub(super) fn parse_block_header(value: &Value) -> SwapResult<BlockHeader> {
    let Some(object) = value.as_object() else {
        return domain_error(SwapQuoteErrorCode::StateStale);
    };
    let number = parse_hex_quantity(
        object
            .get("number")
            .ok_or(SwapQuoteError::Domain(SwapQuoteErrorCode::StateStale))?,
        SwapQuoteErrorCode::StateStale,
    )?;
    let hash = parse_hex_bytes(
        object
            .get("hash")
            .ok_or(SwapQuoteError::Domain(SwapQuoteErrorCode::StateStale))?,
        Some(32),
        SwapQuoteErrorCode::StateStale,
    )?;
    let timestamp = parse_hex_quantity(
        object
            .get("timestamp")
            .ok_or(SwapQuoteError::Domain(SwapQuoteErrorCode::StateStale))?,
        SwapQuoteErrorCode::StateStale,
    )?;
    Ok(BlockHeader {
        number,
        hash,
        timestamp,
    })
}

pub(super) fn parse_address_word(value: &Value) -> SwapResult<String> {
    let value = parse_hex_bytes(value, Some(32), SwapQuoteErrorCode::InvalidPoolState)?;
    let word = &value[2..];
    if !word[..24].bytes().all(|byte| byte == b'0') {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    }
    Ok(format!("0x{}", &word[24..]))
}

fn parse_uint_word(value: &str, maximum_bits: u64) -> SwapResult<BigUint> {
    let parsed = BigUint::parse_bytes(value.as_bytes(), 16)
        .ok_or(SwapQuoteError::Domain(SwapQuoteErrorCode::InvalidPoolState))?;
    if parsed.bits() > maximum_bits {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    }
    Ok(parsed)
}

pub(super) fn parse_reserves(value: &Value) -> SwapResult<(BigUint, BigUint)> {
    let value = parse_hex_bytes(value, Some(96), SwapQuoteErrorCode::InvalidPoolState)?;
    let payload = &value[2..];
    let reserve0 = parse_uint_word(&payload[..64], UINT112_MAX_BITS)?;
    let reserve1 = parse_uint_word(&payload[64..128], UINT112_MAX_BITS)?;
    let _timestamp = parse_uint_word(&payload[128..192], UINT32_MAX_BITS)?;
    Ok((reserve0, reserve1))
}

pub(super) fn rpc_selector(hash: &str) -> Value {
    json!({ "blockHash": hash, "requireCanonical": true })
}

pub(super) fn abi_call(to: &str, data: &str) -> Value {
    json!({ "to": to, "data": data })
}

pub(super) fn encode_address_argument(address: &str) -> SwapResult<String> {
    if !is_evm_address(address) {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    }
    Ok(format!(
        "{}{}",
        "0".repeat(24),
        &address[2..].to_ascii_lowercase()
    ))
}

pub(super) fn is_evm_address(address: &str) -> bool {
    let bytes = address.as_bytes();
    bytes.len() == 42
        && bytes[0] == b'0'
        && bytes[1] == b'x'
        && bytes[2..].iter().all(u8::is_ascii_hexdigit)
}

pub(super) async fn rpc_request(
    transport: &HttpJsonRpcTransport,
    method: &str,
    params: Value,
    options: &RequestOptions,
) -> SwapResult<Value> {
    transport
        .request(method, Some(params), options)
        .await
        .map_err(SwapQuoteError::Upstream)
}
