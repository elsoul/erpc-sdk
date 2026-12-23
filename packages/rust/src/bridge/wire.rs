//! Base58, Base64, and the shape of an unsigned Solana transaction.

use super::errors::{BridgeErrorCode, BridgeResult, bridge_error};

const BASE58_ALPHABET: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

pub(crate) fn encode_base58(bytes: &[u8]) -> String {
    let zeroes = bytes.iter().take_while(|byte| **byte == 0).count();
    if zeroes == bytes.len() {
        return "1".repeat(zeroes);
    }
    let mut digits = vec![0_u8];
    for byte in bytes {
        let mut carry = u32::from(*byte);
        for digit in &mut digits {
            let value = u32::from(*digit) * 256 + carry;
            *digit = u8::try_from(value % 58).expect("base58 digit is bounded");
            carry = value / 58;
        }
        while carry > 0 {
            digits.push(u8::try_from(carry % 58).expect("base58 digit is bounded"));
            carry /= 58;
        }
    }
    let mut result = "1".repeat(zeroes);
    for digit in digits.iter().rev() {
        result.push(BASE58_ALPHABET[usize::from(*digit)] as char);
    }
    result
}

pub(crate) fn decode_base58(value: &str, expected_bytes: usize) -> Result<Vec<u8>, ()> {
    if value.is_empty() || value.len() > expected_bytes.saturating_mul(2) {
        return Err(());
    }
    let mut bytes = vec![0_u8];
    for character in value.bytes() {
        let Some(digit) = BASE58_ALPHABET.iter().position(|entry| *entry == character) else {
            return Err(());
        };
        let mut carry = u32::try_from(digit).expect("base58 digit index is bounded");
        for byte in &mut bytes {
            let current = u32::from(*byte) * 58 + carry;
            *byte = u8::try_from(current % 256).expect("base58 byte is bounded");
            carry = current / 256;
        }
        while carry > 0 {
            bytes.push(u8::try_from(carry % 256).expect("base58 byte is bounded"));
            carry /= 256;
        }
    }
    let zeroes = value.bytes().take_while(|byte| *byte == b'1').count();
    let body_len = usize::from(!(bytes.len() == 1 && bytes[0] == 0)) * bytes.len();
    let mut result = vec![0_u8; zeroes + body_len];
    if body_len > 0 {
        for (index, byte) in bytes.iter().enumerate() {
            let destination = result.len() - 1 - index;
            result[destination] = *byte;
        }
    }
    if result.len() != expected_bytes || encode_base58(&result) != value {
        return Err(());
    }
    Ok(result)
}

const BASE64_ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_digit(value: u8) -> Option<u8> {
    BASE64_ALPHABET
        .iter()
        .position(|entry| *entry == value)
        .and_then(|value| u8::try_from(value).ok())
}

pub(crate) fn decode_base64(value: &str) -> Result<Vec<u8>, ()> {
    if value.is_empty() || value.len() % 4 != 0 {
        return Err(());
    }
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(value.len() / 4 * 3);
    for (group_index, group) in bytes.chunks_exact(4).enumerate() {
        let last = group_index + 1 == bytes.len() / 4;
        let first = base64_digit(group[0]).ok_or(())?;
        let second = base64_digit(group[1]).ok_or(())?;
        let third = if group[2] == b'=' {
            if !last || group[3] != b'=' {
                return Err(());
            }
            None
        } else {
            Some(base64_digit(group[2]).ok_or(())?)
        };
        let fourth = if group[3] == b'=' {
            if !last {
                return Err(());
            }
            None
        } else {
            Some(base64_digit(group[3]).ok_or(())?)
        };
        decoded.push((first << 2) | (second >> 4));
        if let Some(third) = third {
            decoded.push((second << 4) | (third >> 2));
            if let Some(fourth) = fourth {
                decoded.push((third << 6) | fourth);
            } else if third & 0x03 != 0 {
                return Err(());
            }
        } else if second & 0x0f != 0 {
            return Err(());
        }
    }
    if encode_base64(&decoded) != value {
        return Err(());
    }
    Ok(decoded)
}

pub(crate) fn encode_base64(bytes: &[u8]) -> String {
    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied().unwrap_or(0);
        let third = chunk.get(2).copied().unwrap_or(0);
        encoded.push(BASE64_ALPHABET[usize::from(first >> 2)] as char);
        encoded.push(BASE64_ALPHABET[usize::from(((first << 4) | (second >> 4)) & 0x3f)] as char);
        if chunk.len() > 1 {
            encoded
                .push(BASE64_ALPHABET[usize::from(((second << 2) | (third >> 6)) & 0x3f)] as char);
        } else {
            encoded.push('=');
        }
        if chunk.len() > 2 {
            encoded.push(BASE64_ALPHABET[usize::from(third & 0x3f)] as char);
        } else {
            encoded.push('=');
        }
    }
    encoded
}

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
