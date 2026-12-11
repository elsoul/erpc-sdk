//! The pre-send transaction check.
//!
//! SWQoS Premium entries do not simulate transactions and drop malformed ones
//! without a reply, so the SDK refuses anything outside a closed table of wire
//! formats before it is written to a stream:
//!
//! | Format | Recognised by | Size limit |
//! |---|---|---|
//! | legacy | compact signature count, then a message whose first byte has the top bit clear | 1232 bytes |
//! | v0 | compact signature count, then the message version byte `0x80` | 1232 bytes |
//! | v1 (SIMD-0385) | leading version byte `0x81`; signatures are a fixed-length tail | 4096 bytes |
//!
//! Every transaction must also fit one entry stream. Signatures are counted
//! against the message header and must not be all zero; they are not verified
//! cryptographically.

use std::fmt;

use super::error::CheckError;

const SIGNATURE_BYTES: usize = 64;
const ADDRESS_BYTES: usize = 32;
const PACKET_DATA_SIZE: usize = 1232;
const V1_MAX_TRANSACTION_SIZE: usize = 4096;
const MESSAGE_VERSION_PREFIX: u8 = 0x80;
const V1_PREFIX: u8 = MESSAGE_VERSION_PREFIX | 1;
const V1_KNOWN_CONFIG_BITS: u32 = 0b1_1111;
const V1_PRIORITY_FEE_BITS: u32 = 0b11;
/// The System Program address (`11111111111111111111111111111111`).
const SYSTEM_PROGRAM: [u8; ADDRESS_BYTES] = [0; ADDRESS_BYTES];
/// `SystemInstruction::AdvanceNonceAccount` instruction data.
const ADVANCE_NONCE_DATA: [u8; 4] = [4, 0, 0, 0];

/// A Solana transaction wire format accepted by the pre-send check.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum TransactionFormat {
    /// Legacy transaction.
    Legacy,
    /// Version 0 transaction (address lookup tables).
    V0,
    /// Version 1 transaction (SIMD-0385).
    V1,
}

impl TransactionFormat {
    /// The lowercase name used in the shared check vectors.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Legacy => "legacy",
            Self::V0 => "v0",
            Self::V1 => "v1",
        }
    }

    /// The largest serialized transaction this format allows.
    #[must_use]
    pub const fn max_size(self) -> usize {
        match self {
            Self::Legacy | Self::V0 => PACKET_DATA_SIZE,
            Self::V1 => V1_MAX_TRANSACTION_SIZE,
        }
    }
}

impl fmt::Display for TransactionFormat {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// What the pre-send check read from an accepted transaction.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CheckedTransaction {
    format: TransactionFormat,
    size: usize,
    signature_count: usize,
    first_signature: [u8; SIGNATURE_BYTES],
    recent_blockhash: [u8; 32],
    uses_durable_nonce: bool,
}

impl CheckedTransaction {
    /// The wire format.
    #[must_use]
    pub const fn format(&self) -> TransactionFormat {
        self.format
    }

    /// Serialized size in bytes.
    #[must_use]
    pub const fn size(&self) -> usize {
        self.size
    }

    /// Number of signatures.
    #[must_use]
    pub const fn signature_count(&self) -> usize {
        self.signature_count
    }

    /// The first signature (the transaction id) in base58.
    #[must_use]
    pub fn signature(&self) -> String {
        crate::bridge::encode_base58(&self.first_signature)
    }

    /// The recent blockhash (lifetime specifier) in base58. For a
    /// durable-nonce transaction this is the nonce value.
    #[must_use]
    pub fn recent_blockhash(&self) -> String {
        crate::bridge::encode_base58(&self.recent_blockhash)
    }

    /// Whether the first instruction is the System Program's
    /// `AdvanceNonceAccount`, so the transaction's lifetime comes from a
    /// nonce account rather than its blockhash.
    #[must_use]
    pub const fn uses_durable_nonce(&self) -> bool {
        self.uses_durable_nonce
    }
}

/// What the parser read about the message, for `finish_signatures`.
struct MessageFacts<'a> {
    recent_blockhash: [u8; 32],
    account_keys: &'a [u8],
    first_instruction: Option<(u8, &'a [u8])>,
}

impl MessageFacts<'_> {
    /// The rule of `VersionedTransaction::uses_durable_nonce`: instruction 0
    /// calls the System Program (a static account key) with
    /// `AdvanceNonceAccount` data.
    fn uses_durable_nonce(&self) -> bool {
        self.first_instruction.is_some_and(|(program_index, data)| {
            let start = usize::from(program_index) * ADDRESS_BYTES;
            self.account_keys.get(start..start + ADDRESS_BYTES) == Some(&SYSTEM_PROGRAM[..])
                && data.get(..ADVANCE_NONCE_DATA.len()) == Some(&ADVANCE_NONCE_DATA[..])
        })
    }
}

/// Checks a signed transaction against the closed format table before it is
/// sent. Returns what was read, or the first problem found.
pub fn check_transaction(bytes: &[u8]) -> Result<CheckedTransaction, CheckError> {
    let entry_limit = crate::generated::swqos::MAX_STREAM_BYTES;
    let Some(&first) = bytes.first() else {
        return Err(CheckError::Truncated { format: None });
    };
    if bytes.len() > entry_limit {
        return Err(CheckError::TooLarge {
            format: None,
            size: bytes.len(),
            limit: entry_limit,
        });
    }
    let checked = if first & MESSAGE_VERSION_PREFIX == 0 {
        parse_signature_first(bytes)?
    } else if first == V1_PREFIX {
        parse_v1(bytes)?
    } else {
        return Err(CheckError::UnsupportedFormat { first_byte: first });
    };
    let limit = checked.format.max_size().min(entry_limit);
    if checked.size > limit {
        return Err(CheckError::TooLarge {
            format: Some(checked.format),
            size: checked.size,
            limit,
        });
    }
    Ok(checked)
}

struct Reader<'a> {
    bytes: &'a [u8],
    offset: usize,
    format: Option<TransactionFormat>,
}

impl<'a> Reader<'a> {
    const fn new(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            offset: 0,
            format: None,
        }
    }

    const fn truncated(&self) -> CheckError {
        CheckError::Truncated {
            format: self.format,
        }
    }

    const fn malformed(&self, reason: &'static str) -> CheckError {
        CheckError::Malformed {
            format: self.format,
            reason,
        }
    }

    fn take(&mut self, count: usize) -> Result<&'a [u8], CheckError> {
        let end = self
            .offset
            .checked_add(count)
            .filter(|end| *end <= self.bytes.len())
            .ok_or_else(|| self.truncated())?;
        let slice = &self.bytes[self.offset..end];
        self.offset = end;
        Ok(slice)
    }

    fn byte(&mut self) -> Result<u8, CheckError> {
        Ok(self.take(1)?[0])
    }

    /// Reads a compact-u16 (Solana `short_vec`) length: one to three bytes,
    /// seven bits each, canonical encoding only.
    fn compact_u16(&mut self) -> Result<usize, CheckError> {
        let mut value = 0_usize;
        for index in 0..3 {
            let byte = self.byte()?;
            let bits = usize::from(byte & 0x7f);
            if index == 2 && byte > 0x03 {
                return Err(self.malformed("compact length does not fit in 16 bits"));
            }
            value |= bits << (7 * index);
            if byte & 0x80 == 0 {
                if index > 0 && byte == 0 {
                    return Err(self.malformed("compact length is not canonically encoded"));
                }
                return Ok(value);
            }
        }
        Err(self.malformed("compact length is longer than three bytes"))
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], CheckError> {
        let slice = self.take(N)?;
        let mut out = [0_u8; N];
        out.copy_from_slice(slice);
        Ok(out)
    }

    fn skip_items(&mut self, count: usize, width: usize) -> Result<(), CheckError> {
        let total = count.checked_mul(width).ok_or_else(|| self.truncated())?;
        self.take(total).map(|_| ())
    }

    fn finish(&self) -> Result<(), CheckError> {
        let extra = self.bytes.len() - self.offset;
        if extra == 0 {
            Ok(())
        } else {
            Err(CheckError::TrailingBytes {
                format: self.format,
                extra,
            })
        }
    }
}

/// Legacy and v0: compact signature count, signatures, then the message.
fn parse_signature_first(bytes: &[u8]) -> Result<CheckedTransaction, CheckError> {
    let mut reader = Reader::new(bytes);
    let signature_count = reader.compact_u16()?;
    let signatures_start = reader.offset;
    reader.skip_items(signature_count, SIGNATURE_BYTES)?;
    let signatures = &bytes[signatures_start..reader.offset];

    let first = reader.byte()?;
    let (format, required_signatures) = if first & MESSAGE_VERSION_PREFIX == 0 {
        (TransactionFormat::Legacy, first)
    } else if first == MESSAGE_VERSION_PREFIX {
        reader.format = Some(TransactionFormat::V0);
        let required = reader.byte()?;
        (TransactionFormat::V0, required)
    } else {
        return Err(CheckError::UnsupportedFormat { first_byte: first });
    };
    reader.format = Some(format);
    // num_readonly_signed_accounts, num_readonly_unsigned_accounts
    reader.take(2)?;
    let account_count = reader.compact_u16()?;
    let keys_start = reader.offset;
    reader.skip_items(account_count, ADDRESS_BYTES)?;
    let account_keys = &bytes[keys_start..reader.offset];
    let recent_blockhash = reader.array::<32>()?;
    let instruction_count = reader.compact_u16()?;
    let mut first_instruction = None;
    for _ in 0..instruction_count {
        let program_index = reader.byte()?;
        let accounts = reader.compact_u16()?;
        reader.take(accounts)?;
        let data = reader.compact_u16()?;
        let data = reader.take(data)?;
        first_instruction.get_or_insert((program_index, data));
    }
    if format == TransactionFormat::V0 {
        let lookup_count = reader.compact_u16()?;
        for _ in 0..lookup_count {
            reader.take(ADDRESS_BYTES)?;
            let writable = reader.compact_u16()?;
            reader.take(writable)?;
            let readonly = reader.compact_u16()?;
            reader.take(readonly)?;
        }
    }
    reader.finish()?;
    finish_signatures(
        format,
        bytes.len(),
        usize::from(required_signatures),
        signature_count,
        signatures,
        &MessageFacts {
            recent_blockhash,
            account_keys,
            first_instruction,
        },
    )
}

/// v1 (SIMD-0385): version byte, fixed header, addresses, config values,
/// instruction headers and payloads, then `num_required_signatures`
/// signatures with no length prefix.
fn parse_v1(bytes: &[u8]) -> Result<CheckedTransaction, CheckError> {
    let mut reader = Reader::new(bytes);
    reader.format = Some(TransactionFormat::V1);
    reader.byte()?;
    let required_signatures = reader.byte()?;
    // num_readonly_signed_accounts, num_readonly_unsigned_accounts
    reader.take(2)?;
    let mask = u32::from_le_bytes(reader.array::<4>()?);
    if mask & !V1_KNOWN_CONFIG_BITS != 0 {
        return Err(reader.malformed("config mask sets a bit the v1 format does not define"));
    }
    let priority_fee = mask & V1_PRIORITY_FEE_BITS;
    if priority_fee != 0 && priority_fee != V1_PRIORITY_FEE_BITS {
        return Err(reader.malformed("config mask sets only one of the two priority fee bits"));
    }
    let recent_blockhash = reader.array::<32>()?;
    let instruction_count = usize::from(reader.byte()?);
    let address_count = usize::from(reader.byte()?);
    let keys_start = reader.offset;
    reader.skip_items(address_count, ADDRESS_BYTES)?;
    let account_keys = &bytes[keys_start..reader.offset];
    let config_bytes =
        if priority_fee == 0 { 0 } else { 8 } + 4 * ((mask >> 2) & 0b111).count_ones() as usize;
    reader.take(config_bytes)?;
    let headers = reader.take(instruction_count * 4)?;
    let mut first_instruction = None;
    for header in headers.chunks_exact(4) {
        let accounts = usize::from(header[1]);
        let data = usize::from(u16::from_le_bytes([header[2], header[3]]));
        let payload = reader.take(accounts + data)?;
        first_instruction.get_or_insert((header[0], &payload[accounts..]));
    }
    let signature_count = usize::from(required_signatures);
    let signatures_start = reader.offset;
    reader.skip_items(signature_count, SIGNATURE_BYTES)?;
    let signatures = &bytes[signatures_start..reader.offset];
    reader.finish()?;
    finish_signatures(
        TransactionFormat::V1,
        bytes.len(),
        signature_count,
        signature_count,
        signatures,
        &MessageFacts {
            recent_blockhash,
            account_keys,
            first_instruction,
        },
    )
}

fn finish_signatures(
    format: TransactionFormat,
    size: usize,
    required: usize,
    present: usize,
    signatures: &[u8],
    message: &MessageFacts<'_>,
) -> Result<CheckedTransaction, CheckError> {
    if required != present {
        return Err(CheckError::SignatureCountMismatch { required, present });
    }
    if required == 0 {
        return Err(CheckError::Malformed {
            format: Some(format),
            reason: "the message requires no signatures, so there is no fee payer",
        });
    }
    for (index, signature) in signatures.chunks_exact(SIGNATURE_BYTES).enumerate() {
        if signature.iter().all(|byte| *byte == 0) {
            return Err(CheckError::EmptySignature { index });
        }
    }
    let mut first_signature = [0_u8; SIGNATURE_BYTES];
    first_signature.copy_from_slice(&signatures[..SIGNATURE_BYTES]);
    Ok(CheckedTransaction {
        format,
        size,
        signature_count: present,
        first_signature,
        recent_blockhash: message.recent_blockhash,
        uses_durable_nonce: message.uses_durable_nonce(),
    })
}
