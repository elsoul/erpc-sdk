//! Checks the fetched source swap and turns it into a plan entry.

use std::collections::HashSet;

use serde_json::Value;

use super::{
    address::canonical_solana_address,
    encoding::{bytes_to_hex, hex_to_bytes, local_error},
    route::local_parse_integer_number,
    source_swap_check_instructions::{
        exact_object_keys, parse_instruction, validate_ata_setup, validate_compute_instructions,
    },
    source_swap_check_route::validate_jupiter_instruction,
    types::{
        ETHEREUM_CHAIN_ID, EVM_SOURCE_SWAP_SELECTOR, MAX_LOOKUP_TABLES, MAX_ROUTER_CALLDATA_BYTES,
        MayanSwiftV2LocalSourceSwapPlan, UINT64_MAX,
    },
};
use crate::bridge::{
    BridgeAsset, BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2Quote,
    normalize_evm_address,
};

pub(super) fn validate_source_swap(
    quote: &MayanSwiftV2Quote,
    facts: &DirectionFacts,
    raw: &Value,
    state_address: Option<&str>,
    state_token_account: Option<&str>,
    swapper_address: &str,
    minimum_intermediate_amount: &str,
) -> BridgeResult<MayanSwiftV2LocalSourceSwapPlan> {
    if facts.asset == BridgeAsset::Usdc {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        if !exact_object_keys(raw, &["swapRouterAddress", "swapRouterCalldata"]) {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
        let router_address = normalize_evm_address(
            raw.as_object()
                .and_then(|value| value.get("swapRouterAddress"))
                .and_then(Value::as_str)
                .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?,
            BridgeErrorCode::LocalPlanInvalid,
        )?;
        if quote.source_swap.router_kind.as_deref() != Some("provider-selected-evm")
            || quote.source_swap.router_address.as_deref() != Some(router_address.as_str())
        {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
        let calldata = raw
            .as_object()
            .and_then(|value| value.get("swapRouterCalldata"))
            .and_then(Value::as_str)
            .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
        let calldata_bytes =
            hex_to_bytes(calldata).map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?;
        if calldata_bytes.is_empty()
            || !calldata
                .to_ascii_lowercase()
                .starts_with(EVM_SOURCE_SWAP_SELECTOR)
            || calldata_bytes.len() > MAX_ROUTER_CALLDATA_BYTES
        {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
        return Ok(MayanSwiftV2LocalSourceSwapPlan::EvmRouter {
            router_address,
            calldata: format!("0x{}", bytes_to_hex(&calldata_bytes)),
            raw_response_sha256: String::new(),
            raw_provider_source_swap_json: String::new(),
        });
    }
    let root = raw
        .as_object()
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    if root
        .get("tokenLedgerInstruction")
        .is_some_and(|value| !value.is_null())
        || root
            .get("cleanupInstruction")
            .is_some_and(|value| !value.is_null())
        || root
            .get("simulationError")
            .is_some_and(|value| !value.is_null())
        || root
            .get("separateSwapTx")
            .is_some_and(|value| value != &Value::Bool(false) && !value.is_null())
        || root
            .get("jito")
            .is_some_and(|value| value != &Value::Bool(false) && !value.is_null())
    {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let other = root
        .get("otherInstructions")
        .and_then(Value::as_array)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    if !other.is_empty() {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let compute = root
        .get("computeBudgetInstructions")
        .and_then(Value::as_array)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?
        .iter()
        .map(parse_instruction)
        .collect::<BridgeResult<Vec<_>>>()?;
    let setup = root
        .get("setupInstructions")
        .and_then(Value::as_array)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?
        .iter()
        .map(parse_instruction)
        .collect::<BridgeResult<Vec<_>>>()?;
    let swap = parse_instruction(
        root.get("swapInstruction")
            .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?,
    )?;
    validate_compute_instructions(&compute)?;
    validate_ata_setup(
        &setup,
        swapper_address,
        state_address.ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?,
        facts.source_usdc_address,
    )?;
    validate_jupiter_instruction(
        &swap,
        facts,
        quote,
        state_token_account.ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?,
        swapper_address,
        minimum_intermediate_amount,
        raw,
    )?;
    let mut signer_keys = HashSet::new();
    for instruction in compute
        .iter()
        .chain(setup.iter())
        .chain(std::iter::once(&swap))
    {
        for account in &instruction.accounts {
            if account.is_signer {
                signer_keys.insert(account.pubkey.as_str());
            }
        }
    }
    if signer_keys.len() != 1 || !signer_keys.contains(swapper_address) {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let provider_alts = root
        .get("addressLookupTableAddresses")
        .and_then(Value::as_array)
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    if provider_alts.len() > MAX_LOOKUP_TABLES {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let mut address_lookup_table_addresses = Vec::with_capacity(provider_alts.len());
    for address in provider_alts {
        let address = canonical_solana_address(
            address
                .as_str()
                .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?,
            BridgeErrorCode::LocalPlanInvalid,
        )?;
        address_lookup_table_addresses.push(address);
    }
    let prioritization_fee = local_parse_integer_number(
        root.get("prioritizationFeeLamports"),
        BridgeErrorCode::LocalPlanInvalid,
    )?;
    if prioritization_fee.is_some_and(|value| value > UINT64_MAX as u64) {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let compute_unit_limit = local_parse_integer_number(
        root.get("computeUnitLimit"),
        BridgeErrorCode::LocalPlanInvalid,
    )?;
    if compute_unit_limit.is_some_and(|value| value > 1_400_000) {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let mut instructions = compute;
    instructions.extend(setup);
    instructions.push(swap);
    Ok(MayanSwiftV2LocalSourceSwapPlan::SolanaJupiterV6 {
        instructions,
        address_lookup_table_addresses,
        raw_response_sha256: String::new(),
        raw_provider_source_swap_json: String::new(),
    })
}
