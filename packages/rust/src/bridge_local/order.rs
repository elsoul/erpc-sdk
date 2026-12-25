//! The order fields of the raw quote, the order bytes, and the hashes that bind a plan to them.

use serde_json::{Value, json};

use super::{
    address::{
        local_address_equals, local_native_address_bytes, local_required_value, local_uint64,
    },
    encoding::{
        hex_to_bytes, keccak_hex, local_error, sha256_hex, stable_json, write_u16_be, write_u64_be,
    },
    route::{
        local_intermediate_amount, local_parse_integer_number, local_raw_string, local_raw_u64,
    },
    types::{
        ETHEREUM_CHAIN_ID, MAX_ROUTER_CALLDATA_BYTES, MayanSwiftV2LocalSourceSwapPlan,
        ParsedLocalQuote, REFUND_FEE_ALLOWANCE, SOLANA_CHAIN_ID,
    },
};
use crate::bridge::{
    BridgeAsset, BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2Quote, object_value,
    parse_provider_response, refusal, required_node,
};

pub(super) fn validate_raw_router_fields(
    response: &crate::bridge::ProviderResponse,
    quote: &MayanSwiftV2Quote,
    facts: &DirectionFacts,
) -> BridgeResult<()> {
    if !facts.source_swap_required {
        return Ok(());
    }
    let root = &response.root.value;
    if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        let router = local_raw_string(root, "evmSwapRouterAddress", false)?;
        let expected_router = quote
            .source_swap
            .router_address
            .as_deref()
            .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
        let calldata = object_value(&response.root, "evmSwapRouterCalldata");
        if !local_address_equals(Some(&Value::String(router)), expected_router)
            || calldata.is_some_and(|value| !value.is_null() && !is_router_call(value))
        {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
    } else if root
        .as_object()
        .and_then(|object| object.get("evmSwapRouterAddress"))
        .is_some_and(|value| !value.is_null())
    {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    Ok(())
}

fn is_router_call(calldata: &Value) -> bool {
    let calldata = calldata.as_str().filter(|value| value.starts_with("0x"));
    calldata
        .and_then(|calldata| hex_to_bytes(calldata).ok())
        .is_some_and(|bytes| (1..=MAX_ROUTER_CALLDATA_BYTES).contains(&bytes.len()))
}

/// A refund takes these fees out of the order. Beside 10 USDC, they may take no larger share of it
/// than the caller agreed to lose when the order is filled.
fn check_refund_fees(
    quote: &MayanSwiftV2Quote,
    minimum_intermediate_amount: &str,
    cancel_fee: u64,
    refund_fee: u64,
) -> BridgeResult<()> {
    let amount =
        |value: &str| local_uint64(value, true, BridgeErrorCode::LocalPlanInvalid).map(u128::from);
    let amount_in = amount(&quote.amount_in)?;
    let agreed = amount_in.saturating_sub(amount(&quote.minimum_amount_out)?);
    let most = amount(minimum_intermediate_amount)? * agreed;
    // Fees below 10 USDC count as nothing, and always pass.
    let fees =
        (u128::from(cancel_fee) + u128::from(refund_fee)).saturating_sub(REFUND_FEE_ALLOWANCE);
    // The right side fits into 128 bits. A left side that does not is larger.
    if fees.checked_mul(amount_in).is_none_or(|taken| taken > most) {
        return Err(refusal("refund-fees-too-high"));
    }
    Ok(())
}

pub(super) fn parse_local_quote(
    quote: &MayanSwiftV2Quote,
    facts: &DirectionFacts,
) -> BridgeResult<ParsedLocalQuote> {
    let response = parse_provider_response(quote.raw_signed_quote_json.clone())
        .map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    if !matches!(response.root.value, Value::Object(_)) {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let root = &response.root.value;
    let middle_node = required_node(&response.root, "minMiddleAmount")
        .map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    let middle_lexeme = middle_node
        .raw_number
        .as_deref()
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    let mode = local_required_value(root, "swiftAuctionMode", BridgeErrorCode::LocalPlanInvalid)?
        .as_u64()
        .and_then(|value| u8::try_from(value).ok())
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    if mode != 2 && mode != 3 {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let expected_mode = if facts.asset == BridgeAsset::Usdc {
        3
    } else {
        2
    };
    if mode != expected_mode {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    if mode == 3
        && (local_raw_string(root, "expectedAmountOutBaseUnits", false)?
            != local_raw_string(root, "minAmountOutBaseUnits", false)?
            || local_raw_string(root, "minAmountOutBaseUnits", false)?
                != local_raw_string(root, "minReceivedBaseUnits", false)?)
    {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    // An order here brings no gas along, pays no fee to a third party, and is not locked.
    for key in ["gasDrop", "referrerBps", "protocolBps"] {
        let value = object_value(&response.root, key);
        if value != Some(&json!("0"))
            && local_parse_integer_number(value, BridgeErrorCode::LocalPlanInvalid)? != Some(0)
        {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
    }
    if object_value(&response.root, "swiftWrapAndLock")
        .is_some_and(|value| value != &Value::Bool(false))
        || object_value(&response.root, "memoHex").is_some()
    {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    for key in [
        "customPayload",
        "referrer",
        "referrerAddress",
        "swiftRefundAddress",
        "permit",
        "approval",
        "approvalBatch",
        "separateSwapTx",
        "jito",
        "extraInstructions",
    ] {
        if let Some(value) = object_value(&response.root, key) {
            if !value.is_null()
                && value != &Value::Bool(false)
                && value != &Value::String(String::new())
            {
                return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
            }
        }
    }
    let minimum_intermediate_amount = local_intermediate_amount(
        middle_lexeme,
        facts.asset == BridgeAsset::Usdc,
        &quote.amount_in,
    )?;
    let suggested_priority_fee = local_parse_integer_number(
        object_value(&response.root, "suggestedPriorityFee"),
        BridgeErrorCode::LocalPlanInvalid,
    )?;
    if suggested_priority_fee.is_some_and(|value| value > 100_000) {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    let cancel_fee = local_raw_u64(root, "cancelRelayerFee64", false)?;
    let refund_fee = local_raw_u64(root, "refundRelayerFee64", false)?;
    let submit_fee = local_raw_u64(root, "submitRelayerFee64", false)?;
    // The wallet submits its own order, and the Swift program on Solana then allows no fee for it.
    if facts.source_chain_id == SOLANA_CHAIN_ID && submit_fee != 0 {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    check_refund_fees(quote, &minimum_intermediate_amount, cancel_fee, refund_fee)?;
    Ok(ParsedLocalQuote {
        minimum_intermediate_amount,
        mode,
        cancel_fee,
        refund_fee,
        submit_fee,
        suggested_priority_fee,
        raw: response.root.value,
    })
}

pub(super) fn swift_random(
    quote_id: &str,
    order_nonce: &str,
    code: BridgeErrorCode,
) -> BridgeResult<Vec<u8>> {
    let quote_id = hex_to_bytes(quote_id).map_err(|_| local_error(code))?;
    let order_nonce = hex_to_bytes(order_nonce).map_err(|_| local_error(code))?;
    if quote_id.len() != 16 || order_nonce.len() != 16 {
        return Err(local_error(code));
    }
    let mut random = quote_id;
    random.extend(order_nonce);
    Ok(random)
}

fn order_preimage(
    quote: &MayanSwiftV2Quote,
    facts: &DirectionFacts,
    swapper_address: &str,
    destination_address: &str,
    order_nonce: &str,
    cancel_fee: u64,
    refund_fee: u64,
    mode: u8,
) -> BridgeResult<Vec<u8>> {
    let mut preimage = Vec::with_capacity(272);
    preimage.push(1);
    preimage.extend(local_native_address_bytes(
        swapper_address,
        facts.source_chain_id,
        BridgeErrorCode::LocalPlanInvalid,
    )?);
    preimage.extend(write_u16_be(u16::from(facts.source_wormhole_chain_id)));
    preimage.extend(local_native_address_bytes(
        facts.source_usdc_address,
        facts.source_chain_id,
        BridgeErrorCode::LocalPlanInvalid,
    )?);
    preimage.extend(local_native_address_bytes(
        destination_address,
        facts.destination_chain_id,
        BridgeErrorCode::LocalPlanInvalid,
    )?);
    preimage.extend(write_u16_be(u16::from(facts.destination_wormhole_chain_id)));
    preimage.extend(local_native_address_bytes(
        facts.destination_token_address,
        facts.destination_chain_id,
        BridgeErrorCode::LocalPlanInvalid,
    )?);
    preimage.extend(write_u64_be(local_uint64(
        &quote.minimum_amount_out,
        true,
        BridgeErrorCode::LocalPlanInvalid,
    )?));
    preimage.extend(write_u64_be(0));
    preimage.extend(write_u64_be(cancel_fee));
    preimage.extend(write_u64_be(refund_fee));
    preimage.extend(write_u64_be(local_uint64(
        &quote.deadline,
        true,
        BridgeErrorCode::LocalPlanInvalid,
    )?));
    preimage.extend([0_u8; 32]);
    preimage.extend([0_u8, 0_u8, mode]);
    preimage.extend(swift_random(
        &quote.quote_id,
        order_nonce,
        BridgeErrorCode::LocalPlanInvalid,
    )?);
    preimage.extend([0_u8; 32]);
    if preimage.len() != 272 {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    Ok(preimage)
}

pub(super) fn hash_order(
    quote: &MayanSwiftV2Quote,
    facts: &DirectionFacts,
    swapper_address: &str,
    destination_address: &str,
    order_nonce: &str,
    cancel_fee: u64,
    refund_fee: u64,
    mode: u8,
) -> BridgeResult<String> {
    Ok(format!(
        "0x{}",
        keccak_hex(&order_preimage(
            quote,
            facts,
            swapper_address,
            destination_address,
            order_nonce,
            cancel_fee,
            refund_fee,
            mode,
        )?)
    ))
}

pub(super) fn quote_binding_hash(
    facts: &DirectionFacts,
    quote: &MayanSwiftV2Quote,
    raw_quote_sha256: &str,
    order_nonce: &str,
    swapper_address: &str,
    destination_address: &str,
) -> String {
    let value = json!({
        "capabilityId": facts.bridge_capability_id,
        "destinationAddress": destination_address,
        "destinationChainId": facts.destination_chain_id,
        "destinationTokenDeploymentId": facts.destination_token_deployment_id,
        "orderNonce": order_nonce,
        "quoteId": quote.quote_id,
        "rawQuoteSha256": raw_quote_sha256,
        "sourceChainId": facts.source_chain_id,
        "sourceTokenDeploymentId": facts.source_token_deployment_id,
        "swapperAddress": swapper_address,
    });
    sha256_hex(stable_json(&value).as_bytes())
}

fn source_swap_hash_projection(
    source_swap: &MayanSwiftV2LocalSourceSwapPlan,
) -> BridgeResult<Value> {
    let mut value = serde_json::to_value(source_swap)
        .map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    if !matches!(source_swap, MayanSwiftV2LocalSourceSwapPlan::None {}) {
        value
            .as_object_mut()
            .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?
            .remove("rawProviderSourceSwapJson");
    }
    Ok(value)
}

pub(super) fn plan_hash(
    quote_binding_hash: &str,
    source_swap: &MayanSwiftV2LocalSourceSwapPlan,
) -> BridgeResult<String> {
    let value = json!({
        "quoteBindingHash": quote_binding_hash,
        "sourceSwap": source_swap_hash_projection(source_swap)?,
    });
    Ok(sha256_hex(stable_json(&value).as_bytes()))
}
