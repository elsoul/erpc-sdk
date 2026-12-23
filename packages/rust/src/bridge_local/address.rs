//! Addresses of both chains, 64-bit integers, and program derived addresses.

use curve25519_dalek::edwards::CompressedEdwardsY;
use serde_json::Value;
use sha2::{Digest as Sha2Digest, Sha256};

use super::{
    encoding::{hex_to_bytes, local_error},
    types::{ETHEREUM_CHAIN_ID, SOLANA_ASSOCIATED_TOKEN_PROGRAM, SOLANA_TOKEN_PROGRAM, UINT64_MAX},
};
use crate::bridge::{
    BridgeErrorCode, BridgeResult, decode_base58, encode_base58, is_evm_address,
    normalize_evm_address,
};

pub(super) fn canonical_solana_address(value: &str, code: BridgeErrorCode) -> BridgeResult<String> {
    let bytes = decode_base58(value, 32).map_err(|_| local_error(code))?;
    if encode_base58(&bytes) != value {
        return Err(local_error(code));
    }
    Ok(value.to_owned())
}

pub(super) fn local_uint64(
    value: &str,
    positive: bool,
    code: BridgeErrorCode,
) -> BridgeResult<u64> {
    if value.is_empty()
        || value.len() > 20
        || !value.bytes().all(|byte| byte.is_ascii_digit())
        || (value.len() > 1 && value.as_bytes()[0] == b'0')
    {
        return Err(local_error(code));
    }
    let parsed = value.parse::<u128>().map_err(|_| local_error(code))?;
    if parsed > UINT64_MAX || (positive && parsed == 0) {
        return Err(local_error(code));
    }
    u64::try_from(parsed).map_err(|_| local_error(code))
}

pub(super) fn local_value_string(
    value: Option<&Value>,
    code: BridgeErrorCode,
    allow_empty: bool,
) -> BridgeResult<String> {
    let Some(Value::String(value)) = value else {
        return Err(local_error(code));
    };
    if !allow_empty && value.is_empty() {
        return Err(local_error(code));
    }
    Ok(value.clone())
}

pub(super) fn local_required_value<'a>(
    root: &'a Value,
    key: &str,
    code: BridgeErrorCode,
) -> BridgeResult<&'a Value> {
    root.as_object()
        .and_then(|object| object.get(key))
        .ok_or_else(|| local_error(code))
}

pub(super) fn local_address_equals(value: Option<&Value>, expected: &str) -> bool {
    let Some(Value::String(value)) = value else {
        return false;
    };
    if is_evm_address(expected) {
        is_evm_address(value) && value.eq_ignore_ascii_case(expected)
    } else {
        value == expected
    }
}

pub(super) fn local_native_address_bytes(
    value: &str,
    chain_id: &str,
    code: BridgeErrorCode,
) -> BridgeResult<Vec<u8>> {
    if chain_id == ETHEREUM_CHAIN_ID {
        let address = normalize_evm_address(value, code)?;
        let bytes = hex_to_bytes(&address).map_err(|_| local_error(code))?;
        let mut output = vec![0_u8; 12];
        output.extend(bytes);
        Ok(output)
    } else {
        Ok(decode_base58(&canonical_solana_address(value, code)?, 32)
            .map_err(|_| local_error(code))?)
    }
}

pub(super) fn is_on_curve_zip215(bytes: &[u8]) -> bool {
    let Ok(bytes) = <[u8; 32]>::try_from(bytes) else {
        return false;
    };
    CompressedEdwardsY(bytes).decompress().is_some()
}

pub(super) fn find_program_address(
    seeds: &[&[u8]],
    program_id: &str,
    code: BridgeErrorCode,
) -> BridgeResult<String> {
    if seeds.len() > 16 || seeds.iter().any(|seed| seed.len() > 32) {
        return Err(local_error(code));
    }
    let program = decode_base58(program_id, 32).map_err(|_| local_error(code))?;
    let suffix = b"ProgramDerivedAddress";
    for bump in (0_u8..=u8::MAX).rev() {
        let mut preimage = Vec::new();
        for seed in seeds {
            preimage.extend(*seed);
        }
        preimage.push(bump);
        preimage.extend(&program);
        preimage.extend(suffix);
        let mut hasher = Sha256::new();
        hasher.update(preimage);
        let digest = hasher.finalize();
        if !is_on_curve_zip215(&digest) {
            return Ok(encode_base58(&digest));
        }
    }
    Err(local_error(code))
}

pub(super) fn associated_token_address(
    owner: &str,
    mint: &str,
    allow_owner_off_curve: bool,
    code: BridgeErrorCode,
) -> BridgeResult<String> {
    let owner = decode_base58(owner, 32).map_err(|_| local_error(code))?;
    let mint = decode_base58(mint, 32).map_err(|_| local_error(code))?;
    let token_program = decode_base58(SOLANA_TOKEN_PROGRAM, 32).map_err(|_| local_error(code))?;
    if !allow_owner_off_curve && !is_on_curve_zip215(&owner) {
        return Err(local_error(code));
    }
    find_program_address(
        &[&owner, &token_program, &mint],
        SOLANA_ASSOCIATED_TOKEN_PROGRAM,
        code,
    )
}
