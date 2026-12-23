//! Hex, decimal, base58 and base64 text, and the text of an EVM address.

/// Whether a text is `0x` with only hex digits after it.
fn is_hex(value: &str) -> bool {
    value
        .strip_prefix("0x")
        .is_some_and(|digits| digits.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

/// Whether a text is `0x` with exactly this many hex digits after it.
pub(crate) fn is_hex_text(value: &str, digits: usize) -> bool {
    value.len() == digits + 2 && is_hex(value)
}

/// Whether a text is `0x` with whole bytes in hex after it, or with nothing.
pub(crate) fn is_hex_bytes(value: &str) -> bool {
    value.len() % 2 == 0 && is_hex(value)
}

pub(crate) fn is_evm_address(value: &str) -> bool {
    is_hex_text(value, 40)
}

pub(crate) fn is_zero_evm_address(value: &str) -> bool {
    is_evm_address(value) && value[2..].bytes().all(|byte| byte == b'0')
}

/// An EVM address in lower case. The zero address counts as no address.
pub(crate) fn lowercase_evm_address(value: &str) -> Option<String> {
    (is_evm_address(value) && !is_zero_evm_address(value)).then(|| value.to_ascii_lowercase())
}

/// Whether two addresses are the same. The letters of an EVM address may differ
/// in case.
pub(crate) fn same_address(value: &str, expected: &str) -> bool {
    if is_evm_address(expected) {
        value.eq_ignore_ascii_case(expected) && is_evm_address(value)
    } else {
        value == expected
    }
}

/// Whether a text is a decimal number without a sign, a point or a leading zero.
pub(crate) fn is_canonical_decimal(value: &str) -> bool {
    !value.is_empty()
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && (value.len() == 1 || !value.starts_with('0'))
}

/// The number in a canonical decimal text, when it fits 64 bits.
pub(crate) fn canonical_uint64(value: &str) -> Option<u64> {
    is_canonical_decimal(value)
        .then(|| value.parse().ok())
        .flatten()
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_text_has_its_prefix_and_its_exact_length() {
        for (value, digits, expected) in [
            ("0x", 0, true),
            ("0xaF", 2, true),
            ("0xa", 2, false),
            ("0xaF0", 2, false),
            ("0XaF", 2, false),
            ("00aF", 2, false),
            ("0xag", 2, false),
            ("0xé", 2, false),
        ] {
            assert_eq!(is_hex_text(value, digits), expected, "{value}");
        }
        for (value, expected) in [
            ("0x", true),
            ("0xaF", true),
            ("0xaF0", false),
            ("aF", false),
            ("", false),
        ] {
            assert_eq!(is_hex_bytes(value), expected, "{value}");
        }
    }

    #[test]
    fn only_evm_addresses_ignore_case() {
        let lower = format!("0x{}", "ab".repeat(20));
        let upper = format!("0x{}", "AB".repeat(20));
        let solana = "HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b";
        assert!(same_address(&upper, &lower));
        assert!(!same_address(&upper.replace("0x", "0X"), &lower));
        assert!(same_address(solana, solana));
        assert!(!same_address(&solana.to_lowercase(), solana));

        let zero = format!("0x{}", "0".repeat(40));
        assert_eq!(lowercase_evm_address(&upper), Some(lower));
        assert_eq!(lowercase_evm_address(&zero), None);
        assert_eq!(lowercase_evm_address(solana), None);
    }

    #[test]
    fn a_decimal_text_has_one_form() {
        for (value, expected) in [
            ("0", Some(0)),
            ("18446744073709551615", Some(u64::MAX)),
            ("18446744073709551616", None),
            ("00", None),
            ("01", None),
            ("+1", None),
            ("1.0", None),
            (" 1", None),
        ] {
            assert_eq!(canonical_uint64(value), expected, "{value}");
        }
        assert!(is_canonical_decimal("18446744073709551616"));
        assert!(!is_canonical_decimal(""));
    }

    #[test]
    fn base58_and_base64_accept_one_text_for_each_value() {
        let key = [&[0][..], &[7; 31]].concat();
        let text = encode_base58(&key);
        assert_eq!(decode_base58(&text, 32), Ok(key));
        for (value, length) in [
            (text.as_str(), 31),
            (&text, 33),
            (&text[1..], 32),
            ("0", 1),
            ("", 0),
        ] {
            assert_eq!(decode_base58(value, length), Err(()), "{value} {length}");
        }
        for (value, expected) in [
            ("AQID", Ok(vec![1, 2, 3])),
            ("AQI=", Ok(vec![1, 2])),
            ("AQ==", Ok(vec![1])),
            ("AQJ=", Err(())),
            ("AR==", Err(())),
            ("AQ", Err(())),
            ("AQ==AQID", Err(())),
            ("", Err(())),
        ] {
            assert_eq!(decode_base64(value), expected, "{value}");
        }
    }
}
