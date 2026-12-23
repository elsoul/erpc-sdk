//! The shape of an unsigned Solana transaction.

use super::errors::{BridgeErrorCode, BridgeResult, bridge_error};
use crate::shared::encoding::{decode_base58, decode_base64};

struct ByteCursor<'a> {
    bytes: &'a [u8],
    index: usize,
}

impl<'a> ByteCursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, index: 0 }
    }

    fn read(&mut self, count: usize) -> Result<&'a [u8], ()> {
        let end = self.index.checked_add(count).ok_or(())?;
        if end > self.bytes.len() {
            return Err(());
        }
        let value = &self.bytes[self.index..end];
        self.index = end;
        Ok(value)
    }

    fn byte(&mut self) -> Result<u8, ()> {
        Ok(self.read(1)?[0])
    }
}

fn read_short_vec(cursor: &mut ByteCursor<'_>, maximum: usize) -> Result<usize, ()> {
    let mut value = 0_usize;
    let mut shift = 0_u32;
    for count in 0..5 {
        let byte = cursor.byte()?;
        let payload = usize::from(byte & 0x7f);
        if shift >= usize::BITS || payload > (usize::MAX >> shift) {
            return Err(());
        }
        value |= payload << shift;
        if byte & 0x80 == 0 {
            if count > 0 && payload == 0 {
                return Err(());
            }
            if value > maximum {
                return Err(());
            }
            return Ok(value);
        }
        shift += 7;
    }
    Err(())
}

fn all_zero(bytes: &[u8]) -> bool {
    bytes.iter().all(|byte| *byte == 0)
}

#[allow(clippy::ignored_unit_patterns, clippy::too_many_lines)]
pub(super) fn validate_solana_transaction(encoded: &str, fee_payer: &str) -> BridgeResult<String> {
    let bytes = decode_base64(encoded).map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    if bytes.is_empty() || bytes.len() > 1_232 {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    let mut cursor = ByteCursor::new(&bytes);
    let signature_count =
        read_short_vec(&mut cursor, 1).map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    if signature_count != 1
        || !all_zero(
            cursor
                .read(64)
                .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?,
        )
    {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    if cursor
        .byte()
        .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?
        != 0x80
    {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    let required_signatures = cursor
        .byte()
        .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    let readonly_signed = cursor
        .byte()
        .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    let readonly_unsigned = cursor
        .byte()
        .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    if required_signatures != 1 || readonly_signed != 0 {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    let static_key_count =
        read_short_vec(&mut cursor, 64).map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    if static_key_count == 0 || usize::from(readonly_unsigned) >= static_key_count {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    let static_keys = cursor
        .read(static_key_count * 32)
        .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    let payer_bytes =
        decode_base58(fee_payer, 32).map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    if static_keys[..32] != payer_bytes[..] {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    cursor
        .read(32)
        .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    let instruction_count =
        read_short_vec(&mut cursor, 64).map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    let mut largest_account_index = None;
    for _ in 0..instruction_count {
        let program_index = cursor
            .byte()
            .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
        largest_account_index =
            Some(largest_account_index.map_or(program_index, |value: u8| value.max(program_index)));
        let account_count = read_short_vec(&mut cursor, 64)
            .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
        for account_index in cursor
            .read(account_count)
            .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?
        {
            largest_account_index = Some(
                largest_account_index.map_or(*account_index, |value| value.max(*account_index)),
            );
        }
        let data_length = read_short_vec(&mut cursor, 1_024)
            .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
        cursor
            .read(data_length)
            .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    }
    let lookup_count =
        read_short_vec(&mut cursor, 32).map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    let mut loaded_address_count = 0_usize;
    for _ in 0..lookup_count {
        cursor
            .read(32)
            .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
        let writable_count = read_short_vec(&mut cursor, 64)
            .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
        cursor
            .read(writable_count)
            .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
        let readonly_count = read_short_vec(&mut cursor, 64)
            .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
        cursor
            .read(readonly_count)
            .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
        loaded_address_count = loaded_address_count
            .checked_add(writable_count + readonly_count)
            .ok_or_else(|| bridge_error(BridgeErrorCode::BuildInvalid))?;
        if loaded_address_count > 256 {
            return Err(bridge_error(BridgeErrorCode::BuildInvalid));
        }
    }
    if largest_account_index
        .is_some_and(|index| usize::from(index) >= static_key_count + loaded_address_count)
        || cursor.index != bytes.len()
    {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    Ok(encoded.to_owned())
}
