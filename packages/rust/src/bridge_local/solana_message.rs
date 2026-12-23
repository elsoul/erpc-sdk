//! Compiles instructions into a version 0 message.

use std::collections::HashMap;

use super::{
    address::canonical_solana_address,
    encoding::local_error,
    types::{
        LocalLookupTable, MAX_LOOKUP_TABLES, MAX_SOLANA_TRANSACTION_BYTES,
        MayanSwiftV2LocalSourceSwapInstruction,
    },
};
use crate::{
    bridge::{BridgeErrorCode, BridgeResult},
    shared::encoding::{decode_base58, decode_base64, encode_base64},
};

fn encode_short_vec(value: usize, code: BridgeErrorCode) -> BridgeResult<Vec<u8>> {
    if value > u16::MAX as usize {
        return Err(local_error(code));
    }
    let mut value = value;
    let mut output = Vec::new();
    loop {
        let mut byte = u8::try_from(value & 0x7f).map_err(|_| local_error(code))?;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        output.push(byte);
        if value == 0 {
            break;
        }
    }
    Ok(output)
}

#[derive(Clone, Copy, Debug)]
struct SolanaKeyMeta {
    signer: bool,
    writable: bool,
    invoked: bool,
}

#[derive(Clone, Debug)]
struct CompiledSolanaInstruction {
    program_id_index: u8,
    account_key_indexes: Vec<u8>,
    data: Vec<u8>,
}

#[derive(Clone, Debug)]
struct AddressTableLookup {
    account_key: String,
    writable_indexes: Vec<u8>,
    readonly_indexes: Vec<u8>,
}

fn insert_solana_key(
    key_order: &mut Vec<String>,
    key_meta: &mut HashMap<String, SolanaKeyMeta>,
    address: &str,
) {
    if key_meta.contains_key(address) {
        return;
    }
    key_order.push(address.to_owned());
    key_meta.insert(
        address.to_owned(),
        SolanaKeyMeta {
            signer: false,
            writable: false,
            invoked: false,
        },
    );
}

pub(super) fn compile_solana_v0(
    payer: &str,
    recent_blockhash: &str,
    instructions: &[MayanSwiftV2LocalSourceSwapInstruction],
    lookup_tables: &[LocalLookupTable],
) -> BridgeResult<String> {
    let mut key_order = Vec::new();
    let mut key_meta = HashMap::new();
    insert_solana_key(&mut key_order, &mut key_meta, payer);
    if let Some(meta) = key_meta.get_mut(payer) {
        meta.signer = true;
        meta.writable = true;
    }
    for instruction in instructions {
        insert_solana_key(&mut key_order, &mut key_meta, &instruction.program_id);
        if let Some(meta) = key_meta.get_mut(&instruction.program_id) {
            meta.invoked = true;
        }
        for account in &instruction.accounts {
            insert_solana_key(&mut key_order, &mut key_meta, &account.pubkey);
            if let Some(meta) = key_meta.get_mut(&account.pubkey) {
                meta.signer |= account.is_signer;
                meta.writable |= account.is_writable;
            }
        }
    }
    let mut lookup_lookups = Vec::new();
    let mut writable_lookup_keys = Vec::new();
    let mut readonly_lookup_keys = Vec::new();
    for table in lookup_tables {
        let mut writable_indexes = Vec::new();
        let mut readonly_indexes = Vec::new();
        let active = key_order.clone();
        for address in active {
            let Some(meta) = key_meta.get(&address).copied() else {
                continue;
            };
            if meta.signer || meta.invoked || !meta.writable {
                continue;
            }
            let Some(index) = table.addresses.iter().position(|entry| entry == &address) else {
                continue;
            };
            if index > u8::MAX as usize {
                return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
            }
            writable_indexes.push(u8::try_from(index).expect("ALT index fits"));
            writable_lookup_keys.push(address.clone());
            key_order.retain(|entry| entry != &address);
        }
        let active = key_order.clone();
        for address in active {
            let Some(meta) = key_meta.get(&address).copied() else {
                continue;
            };
            if meta.signer || meta.invoked || meta.writable {
                continue;
            }
            let Some(index) = table.addresses.iter().position(|entry| entry == &address) else {
                continue;
            };
            if index > u8::MAX as usize {
                return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
            }
            readonly_indexes.push(u8::try_from(index).expect("ALT index fits"));
            readonly_lookup_keys.push(address.clone());
            key_order.retain(|entry| entry != &address);
        }
        if !writable_indexes.is_empty() || !readonly_indexes.is_empty() {
            lookup_lookups.push(AddressTableLookup {
                account_key: table.address.clone(),
                writable_indexes,
                readonly_indexes,
            });
        }
    }
    if lookup_lookups.len() > MAX_LOOKUP_TABLES {
        return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
    }
    let writable_signers = key_order
        .iter()
        .filter(|address| {
            let meta = key_meta.get(*address).expect("key metadata");
            meta.signer && meta.writable
        })
        .cloned()
        .collect::<Vec<_>>();
    let readonly_signers = key_order
        .iter()
        .filter(|address| {
            let meta = key_meta.get(*address).expect("key metadata");
            meta.signer && !meta.writable
        })
        .cloned()
        .collect::<Vec<_>>();
    let writable_non_signers = key_order
        .iter()
        .filter(|address| {
            let meta = key_meta.get(*address).expect("key metadata");
            !meta.signer && meta.writable
        })
        .cloned()
        .collect::<Vec<_>>();
    let readonly_non_signers = key_order
        .iter()
        .filter(|address| {
            let meta = key_meta.get(*address).expect("key metadata");
            !meta.signer && !meta.writable
        })
        .cloned()
        .collect::<Vec<_>>();
    if writable_signers.len() != 1
        || !readonly_signers.is_empty()
        || writable_signers.first().map(String::as_str) != Some(payer)
    {
        return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
    }
    let static_keys = writable_signers
        .into_iter()
        .chain(readonly_signers)
        .chain(writable_non_signers)
        .chain(readonly_non_signers)
        .collect::<Vec<_>>();
    let mut all_keys = static_keys.clone();
    all_keys.extend(writable_lookup_keys.clone());
    all_keys.extend(readonly_lookup_keys.clone());
    if static_keys.len() > 256 || all_keys.len() > 256 {
        return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
    }
    let key_indexes = all_keys
        .iter()
        .enumerate()
        .map(|(index, address)| {
            (
                address.as_str(),
                u8::try_from(index).expect("key index fits"),
            )
        })
        .collect::<HashMap<_, _>>();
    let mut compiled = Vec::with_capacity(instructions.len());
    for instruction in instructions {
        let program_id_index = *key_indexes
            .get(instruction.program_id.as_str())
            .ok_or_else(|| local_error(BridgeErrorCode::LocalBuildInvalid))?;
        let account_key_indexes = instruction
            .accounts
            .iter()
            .map(|account| {
                key_indexes
                    .get(account.pubkey.as_str())
                    .copied()
                    .ok_or_else(|| local_error(BridgeErrorCode::LocalBuildInvalid))
            })
            .collect::<BridgeResult<Vec<_>>>()?;
        let data = if instruction.data_base64.is_empty() {
            Vec::new()
        } else {
            decode_base64(&instruction.data_base64)
                .map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?
        };
        compiled.push(CompiledSolanaInstruction {
            program_id_index,
            account_key_indexes,
            data,
        });
    }
    let required_signatures = static_keys
        .iter()
        .filter(|address| key_meta.get(*address).is_some_and(|meta| meta.signer))
        .count();
    let readonly_signatures = static_keys
        .iter()
        .filter(|address| {
            key_meta
                .get(*address)
                .is_some_and(|meta| meta.signer && !meta.writable)
        })
        .count();
    let readonly_unsigned = static_keys
        .iter()
        .filter(|address| {
            key_meta
                .get(*address)
                .is_some_and(|meta| !meta.signer && !meta.writable)
        })
        .count();
    let mut message = vec![
        0x80,
        u8::try_from(required_signatures).expect("signature count fits"),
    ];
    message.push(u8::try_from(readonly_signatures).expect("readonly signer count fits"));
    message.push(u8::try_from(readonly_unsigned).expect("readonly unsigned count fits"));
    message.extend(encode_short_vec(
        static_keys.len(),
        BridgeErrorCode::LocalBuildInvalid,
    )?);
    for address in &static_keys {
        message.extend(
            decode_base58(address, 32)
                .map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?,
        );
    }
    message.extend(
        decode_base58(
            &canonical_solana_address(recent_blockhash, BridgeErrorCode::LocalBuildInvalid)?,
            32,
        )
        .map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?,
    );
    message.extend(encode_short_vec(
        compiled.len(),
        BridgeErrorCode::LocalBuildInvalid,
    )?);
    for instruction in &compiled {
        message.push(instruction.program_id_index);
        message.extend(encode_short_vec(
            instruction.account_key_indexes.len(),
            BridgeErrorCode::LocalBuildInvalid,
        )?);
        message.extend(&instruction.account_key_indexes);
        message.extend(encode_short_vec(
            instruction.data.len(),
            BridgeErrorCode::LocalBuildInvalid,
        )?);
        message.extend(&instruction.data);
    }
    message.extend(encode_short_vec(
        lookup_lookups.len(),
        BridgeErrorCode::LocalBuildInvalid,
    )?);
    for lookup in &lookup_lookups {
        message.extend(
            decode_base58(&lookup.account_key, 32)
                .map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?,
        );
        message.extend(encode_short_vec(
            lookup.writable_indexes.len(),
            BridgeErrorCode::LocalBuildInvalid,
        )?);
        message.extend(&lookup.writable_indexes);
        message.extend(encode_short_vec(
            lookup.readonly_indexes.len(),
            BridgeErrorCode::LocalBuildInvalid,
        )?);
        message.extend(&lookup.readonly_indexes);
    }
    let mut transaction =
        encode_short_vec(required_signatures, BridgeErrorCode::LocalBuildInvalid)?;
    transaction.extend(vec![0_u8; required_signatures * 64]);
    transaction.extend(message);
    if transaction.len() > MAX_SOLANA_TRANSACTION_BYTES {
        return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
    }
    Ok(encode_base64(&transaction))
}
