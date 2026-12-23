//! Addresses of both chains, 64-bit integers, and program derived addresses.

use curve25519_dalek::edwards::CompressedEdwardsY;
use serde_json::Value;
use sha2::{Digest as Sha2Digest, Sha256};

use super::{
    encoding::{hex_to_bytes, local_error, local_word_address, write_u16_le},
    types::{
        ETHEREUM_CHAIN_ID, SOLANA_ASSOCIATED_TOKEN_PROGRAM, SOLANA_SWIFT_PROGRAM,
        SOLANA_TOKEN_PROGRAM,
    },
};
use crate::{
    bridge::{BridgeErrorCode, BridgeResult, positive_uint64},
    shared::encoding::{canonical_uint64, decode_base58, encode_base58, same_address},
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
    if positive {
        return positive_uint64(value, code);
    }
    canonical_uint64(value).ok_or_else(|| local_error(code))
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
    matches!(value, Some(Value::String(value)) if same_address(value, expected))
}

pub(super) fn local_native_address_bytes(
    value: &str,
    chain_id: &str,
    code: BridgeErrorCode,
) -> BridgeResult<Vec<u8>> {
    if chain_id == ETHEREUM_CHAIN_ID {
        local_word_address(value, code)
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

/// The account that holds the state of one order.
pub(super) fn swift_state_address(order_hash: &str, code: BridgeErrorCode) -> BridgeResult<String> {
    let order_hash = hex_to_bytes(order_hash).map_err(|()| local_error(code))?;
    find_program_address(
        &[b"STATE_SOURCE", &order_hash, &write_u16_le(2)],
        SOLANA_SWIFT_PROGRAM,
        code,
    )
}

/// The state account of one order, and its token account.
pub(super) fn swift_state_accounts(
    order_hash: &str,
    mint: &str,
    code: BridgeErrorCode,
) -> BridgeResult<(String, String)> {
    let state = swift_state_address(order_hash, code)?;
    let token_account = associated_token_address(&state, mint, true, code)?;
    Ok((state, token_account))
}
