//! Builds the instructions of the Solana source transaction.

use super::{
    address::{
        associated_token_address, find_program_address, local_native_address_bytes, local_uint64,
    },
    encoding::{hex_to_bytes, local_error, write_u16_le, write_u64_le},
    order::swift_random,
    types::{
        MayanSwiftV2LocalSourceSwapInstruction, MayanSwiftV2LocalSourceSwapInstructionAccount,
        MayanSwiftV2LocalSourceSwapPlan, ParsedLocalQuote, SOLANA_ASSOCIATED_TOKEN_PROGRAM,
        SOLANA_COMPUTE_BUDGET_PROGRAM, SOLANA_CPI_PROXY_PROGRAM, SOLANA_FEE_MANAGER_PROGRAM,
        SOLANA_INIT_ORDER_DISCRIMINATOR, SOLANA_JUPITER_V6, SOLANA_SWIFT_PROGRAM,
        SOLANA_SYSTEM_PROGRAM, SOLANA_SYSVAR_RENT, SOLANA_TOKEN_PROGRAM,
    },
};
use crate::bridge::{
    BridgeAsset, BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2Quote, encode_base64,
};

fn wrap_in_cpi_proxy(
    instruction: MayanSwiftV2LocalSourceSwapInstruction,
) -> MayanSwiftV2LocalSourceSwapInstruction {
    let mut accounts = Vec::with_capacity(instruction.accounts.len() + 1);
    accounts.push(MayanSwiftV2LocalSourceSwapInstructionAccount {
        pubkey: instruction.program_id.clone(),
        is_signer: false,
        is_writable: false,
    });
    accounts.extend(instruction.accounts);
    MayanSwiftV2LocalSourceSwapInstruction {
        program_id: SOLANA_CPI_PROXY_PROGRAM.to_owned(),
        accounts,
        data_base64: instruction.data_base64,
    }
}

fn make_ata_instruction(
    swapper_address: &str,
    owner: &str,
    mint: &str,
    allow_owner_off_curve: bool,
) -> BridgeResult<MayanSwiftV2LocalSourceSwapInstruction> {
    let associated = associated_token_address(
        owner,
        mint,
        allow_owner_off_curve,
        BridgeErrorCode::LocalBuildInvalid,
    )?;
    Ok(MayanSwiftV2LocalSourceSwapInstruction {
        program_id: SOLANA_ASSOCIATED_TOKEN_PROGRAM.to_owned(),
        accounts: vec![
            MayanSwiftV2LocalSourceSwapInstructionAccount {
                pubkey: swapper_address.to_owned(),
                is_signer: true,
                is_writable: true,
            },
            MayanSwiftV2LocalSourceSwapInstructionAccount {
                pubkey: associated,
                is_signer: false,
                is_writable: true,
            },
            MayanSwiftV2LocalSourceSwapInstructionAccount {
                pubkey: owner.to_owned(),
                is_signer: false,
                is_writable: false,
            },
            MayanSwiftV2LocalSourceSwapInstructionAccount {
                pubkey: mint.to_owned(),
                is_signer: false,
                is_writable: false,
            },
            MayanSwiftV2LocalSourceSwapInstructionAccount {
                pubkey: SOLANA_SYSTEM_PROGRAM.to_owned(),
                is_signer: false,
                is_writable: false,
            },
            MayanSwiftV2LocalSourceSwapInstructionAccount {
                pubkey: SOLANA_TOKEN_PROGRAM.to_owned(),
                is_signer: false,
                is_writable: false,
            },
            MayanSwiftV2LocalSourceSwapInstructionAccount {
                pubkey: SOLANA_SYSVAR_RENT.to_owned(),
                is_signer: false,
                is_writable: false,
            },
        ],
        data_base64: "AQ==".to_owned(),
    })
}

fn make_spl_transfer_instruction(
    source: &str,
    destination: &str,
    owner: &str,
    amount: u64,
) -> MayanSwiftV2LocalSourceSwapInstruction {
    let mut data = vec![3_u8];
    data.extend(write_u64_le(amount));
    MayanSwiftV2LocalSourceSwapInstruction {
        program_id: SOLANA_TOKEN_PROGRAM.to_owned(),
        accounts: vec![
            MayanSwiftV2LocalSourceSwapInstructionAccount {
                pubkey: source.to_owned(),
                is_signer: false,
                is_writable: true,
            },
            MayanSwiftV2LocalSourceSwapInstructionAccount {
                pubkey: destination.to_owned(),
                is_signer: false,
                is_writable: true,
            },
            MayanSwiftV2LocalSourceSwapInstructionAccount {
                pubkey: owner.to_owned(),
                is_signer: true,
                is_writable: false,
            },
        ],
        data_base64: encode_base64(&data),
    }
}

fn make_compute_unit_price_instruction(
    micro_lamports: u64,
) -> MayanSwiftV2LocalSourceSwapInstruction {
    let mut data = vec![3_u8];
    data.extend(write_u64_le(micro_lamports));
    MayanSwiftV2LocalSourceSwapInstruction {
        program_id: SOLANA_COMPUTE_BUDGET_PROGRAM.to_owned(),
        accounts: Vec::new(),
        data_base64: encode_base64(&data),
    }
}

fn make_swift_init_instruction(
    quote: &MayanSwiftV2Quote,
    facts: &DirectionFacts,
    swapper_address: &str,
    destination_address: &str,
    state_address: &str,
    state_token_account: &str,
    minimum_intermediate_amount: &str,
    cancel_fee: u64,
    refund_fee: u64,
    submit_fee: u64,
    mode: u8,
    order_nonce: &str,
) -> BridgeResult<MayanSwiftV2LocalSourceSwapInstruction> {
    let mut data = vec![0_u8; 198];
    let discriminator = hex_to_bytes(SOLANA_INIT_ORDER_DISCRIMINATOR)
        .map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?;
    data[..8].copy_from_slice(&discriminator);
    let minimum = local_uint64(
        minimum_intermediate_amount,
        true,
        BridgeErrorCode::LocalBuildInvalid,
    )?;
    data[8..16].copy_from_slice(&write_u64_le(minimum));
    data[16] = 0;
    data[17..25].copy_from_slice(&write_u64_le(submit_fee));
    let destination = local_native_address_bytes(
        destination_address,
        facts.destination_chain_id,
        BridgeErrorCode::LocalBuildInvalid,
    )?;
    data[25..57].copy_from_slice(&destination);
    data[57..59].copy_from_slice(&write_u16_le(u16::from(
        facts.destination_wormhole_chain_id,
    )));
    let destination_token = local_native_address_bytes(
        facts.destination_token_address,
        facts.destination_chain_id,
        BridgeErrorCode::LocalBuildInvalid,
    )?;
    data[59..91].copy_from_slice(&destination_token);
    data[91..99].copy_from_slice(&write_u64_le(local_uint64(
        &quote.minimum_amount_out,
        true,
        BridgeErrorCode::LocalBuildInvalid,
    )?));
    data[99..107].copy_from_slice(&write_u64_le(0));
    data[107..115].copy_from_slice(&write_u64_le(cancel_fee));
    data[115..123].copy_from_slice(&write_u64_le(refund_fee));
    data[123..131].copy_from_slice(&write_u64_le(local_uint64(
        &quote.deadline,
        true,
        BridgeErrorCode::LocalBuildInvalid,
    )?));
    data[131..163].fill(0);
    data[163] = 0;
    data[164] = 0;
    data[165] = mode;
    data[166..198].copy_from_slice(&swift_random(
        &quote.quote_id,
        order_nonce,
        BridgeErrorCode::LocalBuildInvalid,
    )?);
    let relayer_account = associated_token_address(
        swapper_address,
        facts.source_usdc_address,
        false,
        BridgeErrorCode::LocalBuildInvalid,
    )?;
    let accounts = vec![
        MayanSwiftV2LocalSourceSwapInstructionAccount {
            pubkey: swapper_address.to_owned(),
            is_signer: false,
            is_writable: false,
        },
        MayanSwiftV2LocalSourceSwapInstructionAccount {
            pubkey: swapper_address.to_owned(),
            is_signer: true,
            is_writable: true,
        },
        MayanSwiftV2LocalSourceSwapInstructionAccount {
            pubkey: state_address.to_owned(),
            is_signer: false,
            is_writable: true,
        },
        MayanSwiftV2LocalSourceSwapInstructionAccount {
            pubkey: state_token_account.to_owned(),
            is_signer: false,
            is_writable: true,
        },
        MayanSwiftV2LocalSourceSwapInstructionAccount {
            pubkey: relayer_account,
            is_signer: false,
            is_writable: true,
        },
        MayanSwiftV2LocalSourceSwapInstructionAccount {
            pubkey: SOLANA_SWIFT_PROGRAM.to_owned(),
            is_signer: false,
            is_writable: false,
        },
        MayanSwiftV2LocalSourceSwapInstructionAccount {
            pubkey: facts.source_usdc_address.to_owned(),
            is_signer: false,
            is_writable: false,
        },
        MayanSwiftV2LocalSourceSwapInstructionAccount {
            pubkey: SOLANA_FEE_MANAGER_PROGRAM.to_owned(),
            is_signer: false,
            is_writable: false,
        },
        MayanSwiftV2LocalSourceSwapInstructionAccount {
            pubkey: SOLANA_TOKEN_PROGRAM.to_owned(),
            is_signer: false,
            is_writable: false,
        },
        MayanSwiftV2LocalSourceSwapInstructionAccount {
            pubkey: SOLANA_SYSTEM_PROGRAM.to_owned(),
            is_signer: false,
            is_writable: false,
        },
    ];
    Ok(MayanSwiftV2LocalSourceSwapInstruction {
        program_id: SOLANA_SWIFT_PROGRAM.to_owned(),
        accounts,
        data_base64: encode_base64(&data),
    })
}

pub(super) fn build_solana_instructions(
    quote: &MayanSwiftV2Quote,
    facts: &DirectionFacts,
    plan: &MayanSwiftV2LocalSourceSwapPlan,
    swapper_address: &str,
    destination_address: &str,
    parsed: &ParsedLocalQuote,
    order_hash: &str,
    order_nonce: &str,
) -> BridgeResult<Vec<MayanSwiftV2LocalSourceSwapInstruction>> {
    let order_hash_bytes =
        hex_to_bytes(order_hash).map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?;
    let state = find_program_address(
        &[b"STATE_SOURCE", &order_hash_bytes, &write_u16_le(2)],
        SOLANA_SWIFT_PROGRAM,
        BridgeErrorCode::LocalBuildInvalid,
    )?;
    let state_token = associated_token_address(
        &state,
        facts.source_usdc_address,
        true,
        BridgeErrorCode::LocalBuildInvalid,
    )?;
    let init = make_swift_init_instruction(
        quote,
        facts,
        swapper_address,
        destination_address,
        &state,
        &state_token,
        &parsed.minimum_intermediate_amount,
        parsed.cancel_fee,
        parsed.refund_fee,
        parsed.submit_fee,
        parsed.mode,
        order_nonce,
    )?;
    if facts.asset == BridgeAsset::Usdc {
        let mut instructions = Vec::new();
        if let Some(fee) = parsed.suggested_priority_fee {
            if fee > 0 {
                instructions.push(make_compute_unit_price_instruction(fee));
            }
        }
        let state_ata =
            make_ata_instruction(swapper_address, &state, facts.source_usdc_address, true)?;
        let trader_ata = associated_token_address(
            swapper_address,
            facts.source_usdc_address,
            false,
            BridgeErrorCode::LocalBuildInvalid,
        )?;
        instructions.push(wrap_in_cpi_proxy(state_ata));
        instructions.push(wrap_in_cpi_proxy(make_spl_transfer_instruction(
            &trader_ata,
            &state_token,
            swapper_address,
            local_uint64(&quote.amount_in, true, BridgeErrorCode::LocalBuildInvalid)?,
        )));
        instructions.push(wrap_in_cpi_proxy(init));
        return Ok(instructions);
    }
    let MayanSwiftV2LocalSourceSwapPlan::SolanaJupiterV6 {
        instructions: source,
        ..
    } = plan
    else {
        return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
    };
    let compute_count = source
        .iter()
        .take_while(|instruction| instruction.program_id == SOLANA_COMPUTE_BUDGET_PROGRAM)
        .count();
    let swap_index = source
        .iter()
        .enumerate()
        .skip(compute_count)
        .find_map(|(index, instruction)| {
            (instruction.program_id == SOLANA_JUPITER_V6).then_some(index)
        })
        .ok_or_else(|| local_error(BridgeErrorCode::LocalBuildInvalid))?;
    if swap_index <= compute_count || source.len() != swap_index + 1 {
        return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
    }
    let mut output = source[..compute_count].to_vec();
    output.extend(
        source[compute_count..swap_index]
            .iter()
            .cloned()
            .map(wrap_in_cpi_proxy),
    );
    output.push(source[swap_index].clone());
    output.push(wrap_in_cpi_proxy(init));
    Ok(output)
}
