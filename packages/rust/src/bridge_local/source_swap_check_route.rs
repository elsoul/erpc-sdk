//! Checks the route instruction against the reviewed pools.

use serde_json::Value;

use super::{
    address::{associated_token_address, local_address_equals, local_uint64},
    encoding::{bytes_to_hex, local_error},
    source_swap_check_instructions::{
        account_at, assert_account, instruction_data, read_u16_le, read_u64_le,
    },
    types::{
        MAX_SOLANA_SWAP_ACCOUNTS, MayanSwiftV2LocalSourceSwapInstruction,
        SOLANA_ANCHOR_EVENT_AUTHORITY, SOLANA_JUPITER_V6, SOLANA_RAYDIUM_CLMM_POOL,
        SOLANA_RAYDIUM_CLMM_PROGRAM, SOLANA_ROUTE_V2_DISCRIMINATOR, SOLANA_ROUTE_V2_RAYDIUM_TAIL,
        SOLANA_ROUTE_V2_WHIRLPOOL_TAIL, SOLANA_TOKEN_PROGRAM, SOLANA_WHIRLPOOL_POOL,
        SOLANA_WHIRLPOOL_PROGRAM,
    },
};
use crate::bridge::{BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2Quote};

pub(super) fn validate_jupiter_instruction(
    instruction: &MayanSwiftV2LocalSourceSwapInstruction,
    facts: &DirectionFacts,
    quote: &MayanSwiftV2Quote,
    state_token_account: &str,
    swapper_address: &str,
    minimum_intermediate_amount: &str,
    source_swap_raw: &Value,
) -> BridgeResult<()> {
    if instruction.program_id != SOLANA_JUPITER_V6
        || instruction.accounts.len() < 8
        || instruction.accounts.len() > MAX_SOLANA_SWAP_ACCOUNTS
    {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let data = instruction_data(instruction)?;
    if data.len() < 28 || bytes_to_hex(&data[..8]) != SOLANA_ROUTE_V2_DISCRIMINATOR {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let quote_response = source_swap_raw
        .as_object()
        .and_then(|value| value.get("quoteResponse"))
        .and_then(Value::as_object)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    let quote_response_raw = quote_response
        .get("raw")
        .and_then(Value::as_object)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    let route_plan = quote_response_raw
        .get("routePlan")
        .and_then(Value::as_array)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    if route_plan.len() != 1 {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let swap_info = route_plan[0]
        .as_object()
        .and_then(|value| value.get("swapInfo"))
        .and_then(Value::as_object)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    for (object, key, expected) in [
        (quote_response, "inputMint", facts.source_token_address),
        (quote_response, "outputMint", facts.source_usdc_address),
        (quote_response_raw, "inputMint", facts.source_token_address),
        (quote_response_raw, "outputMint", facts.source_usdc_address),
        (swap_info, "inputMint", facts.source_token_address),
        (swap_info, "outputMint", facts.source_usdc_address),
    ] {
        if !local_address_equals(object.get(key), expected) {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
    }
    let in_amount = swap_info
        .get("inAmount")
        .and_then(Value::as_str)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    let out_amount = swap_info
        .get("outAmount")
        .and_then(Value::as_str)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    if local_uint64(in_amount, true, BridgeErrorCode::LocalPlanInvalid)?
        != local_uint64(&quote.amount_in, true, BridgeErrorCode::LocalPlanInvalid)?
        || local_uint64(out_amount, true, BridgeErrorCode::LocalPlanInvalid)?
            < local_uint64(
                minimum_intermediate_amount,
                true,
                BridgeErrorCode::LocalPlanInvalid,
            )?
    {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let label = swap_info
        .get("label")
        .and_then(Value::as_str)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    let (expected_tail, expected_count, expected_dex, expected_pool) = match label {
        "Whirlpool" => (
            SOLANA_ROUTE_V2_WHIRLPOOL_TAIL,
            22,
            SOLANA_WHIRLPOOL_PROGRAM,
            SOLANA_WHIRLPOOL_POOL,
        ),
        "Raydium CLMM" => (
            SOLANA_ROUTE_V2_RAYDIUM_TAIL,
            25,
            SOLANA_RAYDIUM_CLMM_PROGRAM,
            SOLANA_RAYDIUM_CLMM_POOL,
        ),
        _ => return Err(local_error(BridgeErrorCode::LocalPlanInvalid)),
    };
    if data.len() != 28 + expected_tail.len() / 2
        || bytes_to_hex(&data[28..]) != expected_tail
        || instruction.accounts.len() != expected_count
        || swap_info.get("ammKey").and_then(Value::as_str) != Some(expected_pool)
    {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    assert_account(account_at(instruction, 10)?, expected_dex, false, false)?;
    assert_account(account_at(instruction, 13)?, expected_pool, false, true)?;
    if read_u64_le(&data, 8)?
        != local_uint64(&quote.amount_in, true, BridgeErrorCode::LocalPlanInvalid)?
        || read_u64_le(&data, 16)?
            < local_uint64(
                minimum_intermediate_amount,
                true,
                BridgeErrorCode::LocalPlanInvalid,
            )?
        || read_u16_le(&data, 26)? != 0
        || read_u16_le(&data, 24)? > 10_000
    {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let trader_eurc = associated_token_address(
        swapper_address,
        facts.source_token_address,
        false,
        BridgeErrorCode::LocalPlanInvalid,
    )?;
    let trader_usdc = associated_token_address(
        swapper_address,
        facts.source_usdc_address,
        false,
        BridgeErrorCode::LocalPlanInvalid,
    )?;
    for (index, expected, signer, writable) in [
        (0, swapper_address, true, false),
        (1, trader_eurc.as_str(), false, true),
        (2, trader_usdc.as_str(), false, true),
        (3, facts.source_token_address, false, false),
        (4, facts.source_usdc_address, false, false),
        (5, SOLANA_TOKEN_PROGRAM, false, false),
        (6, SOLANA_TOKEN_PROGRAM, false, false),
        (7, state_token_account, false, true),
        (8, SOLANA_ANCHOR_EVENT_AUTHORITY, false, false),
        (9, SOLANA_JUPITER_V6, false, false),
    ] {
        assert_account(account_at(instruction, index)?, expected, signer, writable)?;
    }
    if instruction
        .accounts
        .iter()
        .any(|account| account.pubkey == swapper_address && account.is_writable)
    {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    validate_reviewed_route_tuple(
        instruction,
        label,
        facts,
        swapper_address,
        state_token_account,
    )?;
    Ok(())
}

/// Validate the complete reviewed Jupiter route frame.  The common prefix is
/// checked above because it carries dynamic mints and ATAs; this helper closes
/// the remaining DEX-specific positions over both public keys and flags.
fn validate_reviewed_route_tuple(
    instruction: &MayanSwiftV2LocalSourceSwapInstruction,
    label: &str,
    facts: &DirectionFacts,
    swapper_address: &str,
    state_token_account: &str,
) -> BridgeResult<()> {
    let trader_eurc = associated_token_address(
        swapper_address,
        facts.source_token_address,
        false,
        BridgeErrorCode::LocalPlanInvalid,
    )?;
    let trader_usdc = associated_token_address(
        swapper_address,
        facts.source_usdc_address,
        false,
        BridgeErrorCode::LocalPlanInvalid,
    )?;
    let common = [
        (0, swapper_address, true, false),
        (1, trader_eurc.as_str(), false, true),
        (2, trader_usdc.as_str(), false, true),
        (3, facts.source_token_address, false, false),
        (4, facts.source_usdc_address, false, false),
        (5, SOLANA_TOKEN_PROGRAM, false, false),
        (6, SOLANA_TOKEN_PROGRAM, false, false),
        (7, state_token_account, false, true),
        (8, SOLANA_ANCHOR_EVENT_AUTHORITY, false, false),
        (9, SOLANA_JUPITER_V6, false, false),
    ];
    for (index, pubkey, signer, writable) in common {
        assert_account(account_at(instruction, index)?, pubkey, signer, writable)?;
    }

    match label {
        "Whirlpool" => {
            let expected = [
                (10, SOLANA_WHIRLPOOL_PROGRAM, false, false),
                (11, SOLANA_TOKEN_PROGRAM, false, false),
                (12, swapper_address, false, false),
                (13, SOLANA_WHIRLPOOL_POOL, false, true),
                (14, trader_usdc.as_str(), false, true),
                (
                    15,
                    "6i68TM44UYSawGAS4Bx1vX31Af7QNZaRNBLUbc4r8exB",
                    false,
                    true,
                ),
                (16, trader_eurc.as_str(), false, true),
                (
                    17,
                    "8aq9zUXe37KLtXSaEYt7oq65oNAJiu1my2kRNMRPhTD5",
                    false,
                    true,
                ),
                (
                    18,
                    "7qscKXFXCd1WQinZJvSDLsGLTTEwjmd88a871pz2V3Ja",
                    false,
                    true,
                ),
                (
                    19,
                    "CaohZGaBaLmXyFQ4cLc83wGZTET7Mt9xMtUqR9EGaMHF",
                    false,
                    true,
                ),
                (
                    20,
                    "7Mr4WYMiGPAXkyt9ePsHHmV6ust3U6dHwBmyfMRiHPA7",
                    false,
                    true,
                ),
                (
                    21,
                    "9BjNZYSCZ3ac3XUYVKte4YYtmBGd7ATKfRshTGN99NxQ",
                    false,
                    false,
                ),
            ];
            for (index, pubkey, signer, writable) in expected {
                assert_account(account_at(instruction, index)?, pubkey, signer, writable)?;
            }
        }
        "Raydium CLMM" => {
            let expected = [
                (10, SOLANA_RAYDIUM_CLMM_PROGRAM, false, false),
                (11, swapper_address, false, false),
                (
                    12,
                    "9iFER3bpjf1PTTCQCfTRu17EJgvsxo9pVyA9QWwEuX4x",
                    false,
                    false,
                ),
                (13, SOLANA_RAYDIUM_CLMM_POOL, false, true),
                (14, trader_eurc.as_str(), false, true),
                (15, trader_usdc.as_str(), false, true),
                (
                    16,
                    "GFwsANMCPK8W3WhqTnwVP8JiwHaAr3cNDe5TJqgHHSPe",
                    false,
                    true,
                ),
                (
                    17,
                    "ECw2X1TYbsrqFgdiYApNpn2ggznbj8pL5tREpY9Fb8jY",
                    false,
                    true,
                ),
                (
                    18,
                    "2UQncszfVU7igwDiGN3jq2sUKzziLxDZqNsJEXzEob5x",
                    false,
                    true,
                ),
                (19, SOLANA_TOKEN_PROGRAM, false, false),
                (
                    20,
                    "BVvv13QAQjPYKTWrpX7wQbhBAu3pbWwTb8P9SAqgRNKQ",
                    false,
                    true,
                ),
                (
                    21,
                    "4HSR9WBSHgw7n5V8WGYYhLW8g92RPSrgnf2CHzbeQrrr",
                    false,
                    true,
                ),
                (
                    22,
                    "HssFpWsQcNbJXBro1NVWCFAYEh8jp6NJV2nyFhE1zMGj",
                    false,
                    true,
                ),
                (
                    23,
                    "DKcmVcrXuiF5FZre6h8GqurR2sKChUGBakxdTX7dSDw9",
                    false,
                    true,
                ),
                (24, SOLANA_JUPITER_V6, false, false),
            ];
            for (index, pubkey, signer, writable) in expected {
                assert_account(account_at(instruction, index)?, pubkey, signer, writable)?;
            }
        }
        _ => return Err(local_error(BridgeErrorCode::LocalPlanInvalid)),
    }
    Ok(())
}
