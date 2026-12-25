//! Checks what an order depends on in the swap instruction: who signs, how much EURC goes from
//! which account, and where the USDC arrives.
//!
//! The pools between them are the provider's choice. The order's own minimum and the comparisons
//! at the end of the transaction bound what a route can do.

use super::{
    address::{associated_token_address, local_uint64},
    encoding::{bytes_to_hex, local_error},
    source_swap_check_instructions::{
        account_at, assert_account, instruction_data, read_u16_le, read_u64_le,
    },
    types::{
        MayanSwiftV2LocalSourceSwapInstruction, SOLANA_ANCHOR_EVENT_AUTHORITY, SOLANA_JUPITER_V6,
        SOLANA_ROUTE_V2_DISCRIMINATOR, SOLANA_TOKEN_PROGRAM,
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
) -> BridgeResult<()> {
    let code = BridgeErrorCode::LocalPlanInvalid;
    if instruction.program_id != SOLANA_JUPITER_V6 {
        return Err(local_error(code));
    }
    let trader_eurc =
        associated_token_address(swapper_address, facts.source_token_address, false, code)?;
    let trader_usdc =
        associated_token_address(swapper_address, facts.source_usdc_address, false, code)?;
    let head = [
        (swapper_address, true, false),
        (trader_eurc.as_str(), false, true),
        (trader_usdc.as_str(), false, true),
        (facts.source_token_address, false, false),
        (facts.source_usdc_address, false, false),
        (SOLANA_TOKEN_PROGRAM, false, false),
        (SOLANA_TOKEN_PROGRAM, false, false),
        (state_token_account, false, true),
        (SOLANA_ANCHOR_EVENT_AUTHORITY, false, false),
        (SOLANA_JUPITER_V6, false, false),
    ];
    for (index, (expected, signer, writable)) in head.into_iter().enumerate() {
        assert_account(account_at(instruction, index)?, expected, signer, writable)?;
    }
    let mut route_accounts = instruction.accounts.iter().skip(head.len());
    if route_accounts.any(|account| account.is_signer) {
        return Err(local_error(code));
    }
    let data = instruction_data(instruction)?;
    if data.len() < 34
        || bytes_to_hex(&data[..8]) != SOLANA_ROUTE_V2_DISCRIMINATOR
        || read_u64_le(&data, 8)? != local_uint64(&quote.amount_in, true, code)?
        || read_u64_le(&data, 16)? < local_uint64(minimum_intermediate_amount, true, code)?
        || read_u16_le(&data, 24)? > 10_000
        // Two fees: of the platform, and on a better price than the quoted one.
        || data[26..30] != [0; 4]
    {
        return Err(local_error(code));
    }
    Ok(())
}
