//! Encodes the order call of the EVM source transaction.

use super::{
    address::{local_native_address_bytes, local_uint64},
    encoding::{
        bytes_to_hex, hex_to_bytes, local_abi_bytes, local_abi_with_dynamics, local_error,
        local_word_address, local_word_bytes32, local_word_uint,
    },
    order::swift_random,
    types::MayanSwiftV2LocalSourceSwapPlan,
};
use crate::bridge::{BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2Quote};

pub(super) fn build_evm_order_call(
    quote: &MayanSwiftV2Quote,
    facts: &DirectionFacts,
    plan: &MayanSwiftV2LocalSourceSwapPlan,
    swapper_address: &str,
    destination_address: &str,
    minimum_intermediate_amount: &str,
    cancel_fee: u64,
    refund_fee: u64,
    mode: u8,
    order_nonce: &str,
) -> BridgeResult<String> {
    let mut order_words = Vec::new();
    order_words.push(local_word_uint(1));
    order_words.push(local_word_bytes32(
        &local_native_address_bytes(
            swapper_address,
            facts.source_chain_id,
            BridgeErrorCode::LocalBuildInvalid,
        )?,
        BridgeErrorCode::LocalBuildInvalid,
    )?);
    order_words.push(local_word_bytes32(
        &local_native_address_bytes(
            destination_address,
            facts.destination_chain_id,
            BridgeErrorCode::LocalBuildInvalid,
        )?,
        BridgeErrorCode::LocalBuildInvalid,
    )?);
    order_words.push(local_word_uint(u64::from(
        facts.destination_wormhole_chain_id,
    )));
    order_words.push(local_word_bytes32(
        &[0_u8; 32],
        BridgeErrorCode::LocalBuildInvalid,
    )?);
    order_words.push(local_word_bytes32(
        &local_native_address_bytes(
            facts.destination_token_address,
            facts.destination_chain_id,
            BridgeErrorCode::LocalBuildInvalid,
        )?,
        BridgeErrorCode::LocalBuildInvalid,
    )?);
    order_words.push(local_word_uint(local_uint64(
        &quote.minimum_amount_out,
        true,
        BridgeErrorCode::LocalBuildInvalid,
    )?));
    order_words.push(local_word_uint(0));
    order_words.push(local_word_uint(cancel_fee));
    order_words.push(local_word_uint(refund_fee));
    order_words.push(local_word_uint(local_uint64(
        &quote.deadline,
        true,
        BridgeErrorCode::LocalBuildInvalid,
    )?));
    order_words.push(local_word_uint(0));
    order_words.push(local_word_uint(u64::from(mode)));
    order_words.push(local_word_bytes32(
        &swift_random(
            &quote.quote_id,
            order_nonce,
            BridgeErrorCode::LocalBuildInvalid,
        )?,
        BridgeErrorCode::LocalBuildInvalid,
    )?);
    let mut inner_head = vec![
        local_word_address(
            facts.source_usdc_address,
            BridgeErrorCode::LocalBuildInvalid,
        )?,
        local_word_uint(local_uint64(
            &quote.amount_in,
            true,
            BridgeErrorCode::LocalBuildInvalid,
        )?),
    ];
    inner_head.extend(order_words);
    let swift_call = local_abi_with_dynamics(&inner_head, &[Vec::new()]);
    let mut swift_call_data = b"a3a30834".to_vec();
    swift_call_data.extend(bytes_to_hex(&swift_call).as_bytes());
    let swift_call_data = hex_to_bytes(&format!(
        "0x{}",
        String::from_utf8(swift_call_data).expect("hex UTF-8")
    ))
    .map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?;
    match plan {
        MayanSwiftV2LocalSourceSwapPlan::None {} => {
            let head = vec![
                local_word_address(
                    facts.source_usdc_address,
                    BridgeErrorCode::LocalBuildInvalid,
                )?,
                local_word_uint(local_uint64(
                    &quote.amount_in,
                    true,
                    BridgeErrorCode::LocalBuildInvalid,
                )?),
                local_word_uint(0),
                local_word_uint(0),
                local_word_uint(0),
                local_word_bytes32(&[0_u8; 32], BridgeErrorCode::LocalBuildInvalid)?,
                local_word_bytes32(&[0_u8; 32], BridgeErrorCode::LocalBuildInvalid)?,
                local_word_address(facts.swift_contract, BridgeErrorCode::LocalBuildInvalid)?,
            ];
            let outer = local_abi_with_dynamics(&head, &[swift_call_data]);
            let mut output = String::from("0xe4269fc4");
            output.push_str(&bytes_to_hex(&outer));
            Ok(output)
        }
        MayanSwiftV2LocalSourceSwapPlan::EvmRouter {
            router_address,
            calldata,
            ..
        } => {
            let router_data = hex_to_bytes(calldata)
                .map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?;
            let router_offset = 13 * 32;
            let swift_offset = router_offset + 32 + router_data.len().div_ceil(32) * 32;
            let head = vec![
                local_word_address(
                    facts.source_token_address,
                    BridgeErrorCode::LocalBuildInvalid,
                )?,
                local_word_uint(local_uint64(
                    &quote.amount_in,
                    true,
                    BridgeErrorCode::LocalBuildInvalid,
                )?),
                local_word_uint(0),
                local_word_uint(0),
                local_word_uint(0),
                local_word_bytes32(&[0_u8; 32], BridgeErrorCode::LocalBuildInvalid)?,
                local_word_bytes32(&[0_u8; 32], BridgeErrorCode::LocalBuildInvalid)?,
                local_word_address(router_address, BridgeErrorCode::LocalBuildInvalid)?,
                local_word_uint(u64::try_from(router_offset).expect("offset fits u64")),
                local_word_address(
                    facts.source_usdc_address,
                    BridgeErrorCode::LocalBuildInvalid,
                )?,
                local_word_uint(local_uint64(
                    minimum_intermediate_amount,
                    true,
                    BridgeErrorCode::LocalBuildInvalid,
                )?),
                local_word_address(facts.swift_contract, BridgeErrorCode::LocalBuildInvalid)?,
                local_word_uint(u64::try_from(swift_offset).expect("offset fits u64")),
            ];
            // The outer router tuple already carries both dynamic offsets in
            // its explicit 13-word head. Unlike the nested Swift call, its
            // ABI encoder appends the two byte tails directly after that
            // head, so no extra offset words are inserted here.
            let mut outer = head.into_iter().flatten().collect::<Vec<_>>();
            outer.extend(local_abi_bytes(&router_data));
            outer.extend(local_abi_bytes(&swift_call_data));
            let mut output = String::from("0x30dedc57");
            output.push_str(&bytes_to_hex(&outer));
            Ok(output)
        }
        MayanSwiftV2LocalSourceSwapPlan::SolanaJupiterV6 { .. } => {
            Err(local_error(BridgeErrorCode::LocalBuildInvalid))
        }
    }
}
