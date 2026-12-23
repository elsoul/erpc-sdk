//! Reads the instructions of a source swap and checks the ones around the route.

use std::collections::HashSet;

use serde_json::Value;

use super::{
    address::{associated_token_address, canonical_solana_address},
    encoding::local_error,
    types::{
        MAX_SOLANA_SWAP_ACCOUNTS, MAX_SOLANA_SWAP_DATA_BYTES,
        MayanSwiftV2LocalSourceSwapInstruction, MayanSwiftV2LocalSourceSwapInstructionAccount,
        SOLANA_ASSOCIATED_TOKEN_PROGRAM, SOLANA_COMPUTE_BUDGET_PROGRAM, SOLANA_SYSTEM_PROGRAM,
        SOLANA_TOKEN_PROGRAM,
    },
};
use crate::{
    bridge::{BridgeErrorCode, BridgeResult},
    shared::encoding::{decode_base64, encode_base64},
};

pub(super) fn exact_object_keys(value: &Value, expected: &[&str]) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    let mut actual = object.keys().map(String::as_str).collect::<Vec<_>>();
    actual.sort_unstable();
    let mut expected = expected.to_vec();
    expected.sort_unstable();
    actual == expected
}

pub(super) fn parse_instruction(
    value: &Value,
) -> BridgeResult<MayanSwiftV2LocalSourceSwapInstruction> {
    if !exact_object_keys(value, &["programId", "accounts", "data"]) {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let object = value
        .as_object()
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    let program_id = canonical_solana_address(
        object
            .get("programId")
            .and_then(Value::as_str)
            .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?,
        BridgeErrorCode::LocalPlanInvalid,
    )?;
    let accounts = object
        .get("accounts")
        .and_then(Value::as_array)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    if accounts.len() > MAX_SOLANA_SWAP_ACCOUNTS {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let mut parsed_accounts = Vec::with_capacity(accounts.len());
    for account in accounts {
        if !exact_object_keys(account, &["pubkey", "isSigner", "isWritable"]) {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
        let account = account
            .as_object()
            .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
        parsed_accounts.push(MayanSwiftV2LocalSourceSwapInstructionAccount {
            pubkey: canonical_solana_address(
                account
                    .get("pubkey")
                    .and_then(Value::as_str)
                    .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?,
                BridgeErrorCode::LocalPlanInvalid,
            )?,
            is_signer: account
                .get("isSigner")
                .and_then(Value::as_bool)
                .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?,
            is_writable: account
                .get("isWritable")
                .and_then(Value::as_bool)
                .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?,
        });
    }
    let data_base64 = object
        .get("data")
        .and_then(Value::as_str)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    let data = if data_base64.is_empty() {
        Vec::new()
    } else {
        decode_base64(data_base64).map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?
    };
    if data.len() > MAX_SOLANA_SWAP_DATA_BYTES || encode_base64(&data) != data_base64 {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    Ok(MayanSwiftV2LocalSourceSwapInstruction {
        program_id,
        accounts: parsed_accounts,
        data_base64: data_base64.to_owned(),
    })
}

pub(super) fn instruction_data(
    instruction: &MayanSwiftV2LocalSourceSwapInstruction,
) -> BridgeResult<Vec<u8>> {
    if instruction.data_base64.is_empty() {
        Ok(Vec::new())
    } else {
        decode_base64(&instruction.data_base64)
            .map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))
    }
}

pub(super) fn account_at<'a>(
    instruction: &'a MayanSwiftV2LocalSourceSwapInstruction,
    index: usize,
) -> BridgeResult<&'a MayanSwiftV2LocalSourceSwapInstructionAccount> {
    instruction
        .accounts
        .get(index)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))
}

pub(super) fn assert_account(
    account: &MayanSwiftV2LocalSourceSwapInstructionAccount,
    pubkey: &str,
    is_signer: bool,
    is_writable: bool,
) -> BridgeResult<()> {
    if account.pubkey != pubkey
        || account.is_signer != is_signer
        || account.is_writable != is_writable
    {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    Ok(())
}

pub(super) fn validate_compute_instructions(
    instructions: &[MayanSwiftV2LocalSourceSwapInstruction],
) -> BridgeResult<()> {
    if instructions.len() > 2 {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let mut tags = HashSet::new();
    for instruction in instructions {
        if instruction.program_id != SOLANA_COMPUTE_BUDGET_PROGRAM
            || !instruction.accounts.is_empty()
        {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
        let data = instruction_data(instruction)?;
        let tag = *data
            .first()
            .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
        if (tag != 2 && tag != 3) || !tags.insert(tag) {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
        if tag == 2 {
            if data.len() != 5 {
                return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
            }
            let value = u32::from_le_bytes(data[1..5].try_into().expect("compute bytes"));
            if value > 1_400_000 {
                return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
            }
        } else {
            if data.len() != 9 {
                return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
            }
            let value = u64::from_le_bytes(data[1..9].try_into().expect("compute bytes"));
            if value > 100_000 {
                return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
            }
        }
    }
    Ok(())
}

pub(super) fn validate_ata_setup(
    instructions: &[MayanSwiftV2LocalSourceSwapInstruction],
    swapper_address: &str,
    state_address: &str,
    source_usdc_address: &str,
) -> BridgeResult<()> {
    if instructions.is_empty() || instructions.len() > 2 {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let mut owners = HashSet::new();
    for instruction in instructions {
        if instruction.program_id != SOLANA_ASSOCIATED_TOKEN_PROGRAM
            || instruction.accounts.len() != 6
        {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
        assert_account(account_at(instruction, 0)?, swapper_address, true, true)?;
        let owner = &account_at(instruction, 2)?.pubkey;
        if owner != swapper_address && owner != state_address {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
        // The ATA owner is data, not an additional signer or writable account.
        // A provider response that upgrades either flag could make a caller
        // sign for, or mutate, an arbitrary account during setup.
        assert_account(account_at(instruction, 2)?, owner, false, false)?;
        if !owners.insert(owner.clone()) {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
        let expected_ata = associated_token_address(
            owner,
            source_usdc_address,
            owner == state_address,
            BridgeErrorCode::LocalPlanInvalid,
        )?;
        assert_account(account_at(instruction, 1)?, &expected_ata, false, true)?;
        assert_account(
            account_at(instruction, 3)?,
            source_usdc_address,
            false,
            false,
        )?;
        assert_account(
            account_at(instruction, 4)?,
            SOLANA_SYSTEM_PROGRAM,
            false,
            false,
        )?;
        assert_account(
            account_at(instruction, 5)?,
            SOLANA_TOKEN_PROGRAM,
            false,
            false,
        )?;
        let data = instruction_data(instruction)?;
        if !(data.is_empty() || data == [1]) {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
    }
    if !owners.contains(state_address) {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    Ok(())
}

pub(super) fn read_u64_le(data: &[u8], start: usize) -> BridgeResult<u64> {
    let bytes = data
        .get(start..start + 8)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    Ok(u64::from_le_bytes(bytes.try_into().expect("u64 bytes")))
}

pub(super) fn read_u16_le(data: &[u8], start: usize) -> BridgeResult<u16> {
    let bytes = data
        .get(start..start + 2)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    Ok(u16::from_le_bytes(bytes.try_into().expect("u16 bytes")))
}
