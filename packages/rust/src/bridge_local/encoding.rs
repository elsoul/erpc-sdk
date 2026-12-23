//! Hex, hashes, canonical JSON, ABI words, and little- and big-endian integers.

use serde_json::Value;
use sha2::{Digest as Sha2Digest, Sha256};
use sha3::Keccak256;

use crate::bridge::{BridgeErrorCode, BridgeResult, bridge_error, normalize_evm_address};

pub(super) fn local_error(code: BridgeErrorCode) -> crate::bridge::BridgeError {
    bridge_error(code)
}

pub(super) fn bytes_to_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(char::from(DIGITS[usize::from(byte >> 4)]));
        output.push(char::from(DIGITS[usize::from(byte & 15)]));
    }
    output
}

pub(super) fn hex_to_bytes(value: &str) -> Result<Vec<u8>, ()> {
    let value = value.strip_prefix("0x").unwrap_or(value);
    if value.len() % 2 != 0 || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(());
    }
    let mut output = Vec::with_capacity(value.len() / 2);
    for chunk in value.as_bytes().chunks_exact(2) {
        let high = (chunk[0] as char).to_digit(16).ok_or(())?;
        let low = (chunk[1] as char).to_digit(16).ok_or(())?;
        output.push(u8::try_from((high << 4) | low).map_err(|_| ())?);
    }
    Ok(output)
}

pub(super) fn sha256_hex(value: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(value);
    bytes_to_hex(&hasher.finalize())
}

pub(super) fn keccak_hex(value: &[u8]) -> String {
    let mut hasher = Keccak256::new();
    hasher.update(value);
    bytes_to_hex(&hasher.finalize())
}

pub(super) fn stable_json(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        Value::Bool(value) => value.to_string(),
        Value::Number(value) => value.to_string(),
        Value::String(value) => serde_json::to_string(value).expect("JSON string serializes"),
        Value::Array(values) => format!(
            "[{}]",
            values.iter().map(stable_json).collect::<Vec<_>>().join(",")
        ),
        Value::Object(values) => {
            let mut keys = values.keys().collect::<Vec<_>>();
            keys.sort();
            format!(
                "{{{}}}",
                keys.into_iter()
                    .map(|key| format!(
                        "{}:{}",
                        serde_json::to_string(key).expect("JSON key serializes"),
                        stable_json(&values[key])
                    ))
                    .collect::<Vec<_>>()
                    .join(",")
            )
        }
    }
}

pub(super) fn local_word_uint(value: u64) -> Vec<u8> {
    let mut output = vec![0_u8; 32];
    output[24..].copy_from_slice(&value.to_be_bytes());
    output
}

pub(super) fn local_word_bytes32(value: &[u8], code: BridgeErrorCode) -> BridgeResult<Vec<u8>> {
    if value.len() != 32 {
        return Err(local_error(code));
    }
    Ok(value.to_vec())
}

pub(super) fn local_word_address(value: &str, code: BridgeErrorCode) -> BridgeResult<Vec<u8>> {
    let address = normalize_evm_address(value, code)?;
    let bytes = hex_to_bytes(&address).map_err(|_| local_error(code))?;
    let mut output = vec![0_u8; 12];
    output.extend(bytes);
    Ok(output)
}

fn local_pad32(value: &[u8]) -> Vec<u8> {
    let mut output = vec![0_u8; value.len().div_ceil(32) * 32];
    output[..value.len()].copy_from_slice(value);
    output
}

pub(super) fn local_abi_bytes(value: &[u8]) -> Vec<u8> {
    let mut output = local_word_uint(u64::try_from(value.len()).expect("ABI bytes fit u64"));
    output.extend(local_pad32(value));
    output
}

pub(super) fn local_abi_with_dynamics(head: &[Vec<u8>], dynamics: &[Vec<u8>]) -> Vec<u8> {
    let head_size = (head.len() + dynamics.len()) * 32;
    let mut offset = head_size;
    let offsets = dynamics
        .iter()
        .map(|value| {
            let current = offset;
            offset += 32 + value.len().div_ceil(32) * 32;
            current
        })
        .collect::<Vec<_>>();
    let mut output = Vec::new();
    for word in head {
        output.extend(word);
    }
    for value in offsets {
        output.extend(local_word_uint(
            u64::try_from(value).expect("ABI offset fits u64"),
        ));
    }
    for value in dynamics {
        output.extend(local_abi_bytes(value));
    }
    output
}

pub(super) fn write_u16_be(value: u16) -> [u8; 2] {
    value.to_be_bytes()
}

pub(super) fn write_u16_le(value: u16) -> [u8; 2] {
    value.to_le_bytes()
}

pub(super) fn write_u64_be(value: u64) -> [u8; 8] {
    value.to_be_bytes()
}

pub(super) fn write_u64_le(value: u64) -> [u8; 8] {
    value.to_le_bytes()
}
