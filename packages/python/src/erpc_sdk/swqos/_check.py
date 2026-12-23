"""The pre-send transaction check.

SWQoS Premium entries do not simulate transactions and drop malformed ones
without a reply, so the SDK refuses anything outside a closed table of wire
formats before it is written to a stream:

- legacy: compact signature count, then a message whose first byte has the top bit
  clear; at most 1232 bytes.
- v0: compact signature count, then the message version byte `0x80`; at most 1232 bytes.
- v1 (SIMD-0385): leading version byte `0x81`, signatures are a fixed-length tail; at
  most 4096 bytes.

Every transaction must also fit one entry stream. Signatures are counted
against the message header and must not be all zero; they are not verified
cryptographically.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

from .._swqos_data import MAX_STREAM_BYTES
from ..bridge._wire import _base58_encode
from ._errors import CheckErrorKind, SwqosCheckError

_SIGNATURE_BYTES = 64
_ADDRESS_BYTES = 32
_PACKET_DATA_SIZE = 1232
_V1_MAX_TRANSACTION_SIZE = 4096
_MESSAGE_VERSION_PREFIX = 0x80
_V1_PREFIX = _MESSAGE_VERSION_PREFIX | 1
_V1_KNOWN_CONFIG_BITS = 0b1_1111
_V1_PRIORITY_FEE_BITS = 0b11
# The System Program address (`11111111111111111111111111111111`).
_SYSTEM_PROGRAM = bytes(_ADDRESS_BYTES)
# `SystemInstruction::AdvanceNonceAccount` instruction data.
_ADVANCE_NONCE_DATA = bytes([4, 0, 0, 0])


class TransactionFormat(StrEnum):
    """A Solana transaction wire format accepted by the pre-send check."""

    LEGACY = "legacy"
    V0 = "v0"
    V1 = "v1"

    @property
    def max_size(self) -> int:
        """The largest serialized transaction this format allows."""
        return _V1_MAX_TRANSACTION_SIZE if self is TransactionFormat.V1 else _PACKET_DATA_SIZE


@dataclass(frozen=True, slots=True)
class CheckedTransaction:
    """What the pre-send check read from an accepted transaction."""

    format: TransactionFormat
    """The wire format."""
    size: int
    """Serialized size in bytes."""
    signature_count: int
    """Number of signatures."""
    signature: str
    """The first signature (the transaction id) in base58."""
    recent_blockhash: str
    """The recent blockhash (lifetime specifier) in base58; the nonce value for a
    durable-nonce transaction."""
    uses_durable_nonce: bool
    """Whether the first instruction is the System Program's `AdvanceNonceAccount`,
    so the transaction's lifetime comes from a nonce account rather than its blockhash."""


class _Reader:
    def __init__(self, data: bytes) -> None:
        self.data = data
        self.offset = 0
        self.format: TransactionFormat | None = None

    def truncated(self) -> SwqosCheckError:
        return SwqosCheckError(CheckErrorKind.TRUNCATED, format=self.format)

    def malformed(self, reason: str) -> SwqosCheckError:
        return SwqosCheckError(CheckErrorKind.MALFORMED, format=self.format, reason=reason)

    def take(self, count: int) -> bytes:
        end = self.offset + count
        if end > len(self.data):
            raise self.truncated()
        taken = self.data[self.offset : end]
        self.offset = end
        return taken

    def byte(self) -> int:
        return self.take(1)[0]

    def compact_u16(self) -> int:
        """A Solana `short_vec` length: one to three bytes, seven bits each, canonical only."""
        value = 0
        for index in range(3):
            byte = self.byte()
            if index == 2 and byte > 0x03:
                raise self.malformed("compact length does not fit in 16 bits")
            value |= (byte & 0x7F) << (7 * index)
            if byte & 0x80 == 0:
                if index > 0 and byte == 0:
                    raise self.malformed("compact length is not canonically encoded")
                return value
        raise self.malformed("compact length is longer than three bytes")

    def finish(self) -> None:
        extra = len(self.data) - self.offset
        if extra:
            raise SwqosCheckError(CheckErrorKind.TRAILING_BYTES, format=self.format, extra=extra)


@dataclass(frozen=True, slots=True)
class _MessageFacts:
    recent_blockhash: bytes
    account_keys: bytes
    first_instruction: tuple[int, bytes] | None

    def uses_durable_nonce(self) -> bool:
        """The rule of `VersionedTransaction::uses_durable_nonce`: instruction 0 calls the
        System Program (a static account key) with `AdvanceNonceAccount` data."""
        if self.first_instruction is None:
            return False
        program_index, data = self.first_instruction
        start = program_index * _ADDRESS_BYTES
        return (
            self.account_keys[start : start + _ADDRESS_BYTES] == _SYSTEM_PROGRAM
            and data[: len(_ADVANCE_NONCE_DATA)] == _ADVANCE_NONCE_DATA
        )


def check_transaction(transaction: bytes | bytearray | memoryview) -> CheckedTransaction:
    """Checks a signed transaction against the closed format table before it is sent.

    Returns what was read, or raises `SwqosCheckError` for the first problem found.
    """
    if not isinstance(transaction, (bytes, bytearray, memoryview)):
        raise TypeError("transaction must be bytes-like")
    data = bytes(transaction)
    entry_limit = MAX_STREAM_BYTES
    if not data:
        raise SwqosCheckError(CheckErrorKind.TRUNCATED)
    if len(data) > entry_limit:
        raise SwqosCheckError(CheckErrorKind.TOO_LARGE, size=len(data), limit=entry_limit)
    first = data[0]
    if first & _MESSAGE_VERSION_PREFIX == 0:
        checked = _parse_signature_first(data)
    elif first == _V1_PREFIX:
        checked = _parse_v1(data)
    else:
        raise SwqosCheckError(CheckErrorKind.UNSUPPORTED_FORMAT, first_byte=first)
    limit = min(checked.format.max_size, entry_limit)
    if checked.size > limit:
        raise SwqosCheckError(
            CheckErrorKind.TOO_LARGE, format=checked.format, size=checked.size, limit=limit
        )
    return checked


def _parse_signature_first(data: bytes) -> CheckedTransaction:
    """Legacy and v0: compact signature count, signatures, then the message."""
    reader = _Reader(data)
    signature_count = reader.compact_u16()
    signatures = reader.take(signature_count * _SIGNATURE_BYTES)

    first = reader.byte()
    if first & _MESSAGE_VERSION_PREFIX == 0:
        format_, required_signatures = TransactionFormat.LEGACY, first
    elif first == _MESSAGE_VERSION_PREFIX:
        reader.format = TransactionFormat.V0
        format_, required_signatures = TransactionFormat.V0, reader.byte()
    else:
        raise SwqosCheckError(CheckErrorKind.UNSUPPORTED_FORMAT, first_byte=first)
    reader.format = format_
    # num_readonly_signed_accounts, num_readonly_unsigned_accounts
    reader.take(2)
    account_keys = reader.take(reader.compact_u16() * _ADDRESS_BYTES)
    recent_blockhash = reader.take(32)
    first_instruction: tuple[int, bytes] | None = None
    for _ in range(reader.compact_u16()):
        program_index = reader.byte()
        reader.take(reader.compact_u16())
        instruction_data = reader.take(reader.compact_u16())
        if first_instruction is None:
            first_instruction = (program_index, instruction_data)
    if format_ is TransactionFormat.V0:
        for _ in range(reader.compact_u16()):
            reader.take(_ADDRESS_BYTES)
            reader.take(reader.compact_u16())
            reader.take(reader.compact_u16())
    reader.finish()
    return _finish_signatures(
        format_,
        len(data),
        required_signatures,
        signature_count,
        signatures,
        _MessageFacts(recent_blockhash, account_keys, first_instruction),
    )


def _parse_v1(data: bytes) -> CheckedTransaction:
    """v1 (SIMD-0385): version byte, fixed header, addresses, config values, instruction
    headers and payloads, then `num_required_signatures` signatures with no length prefix."""
    reader = _Reader(data)
    reader.format = TransactionFormat.V1
    reader.byte()
    required_signatures = reader.byte()
    # num_readonly_signed_accounts, num_readonly_unsigned_accounts
    reader.take(2)
    mask = int.from_bytes(reader.take(4), "little")
    if mask & ~_V1_KNOWN_CONFIG_BITS:
        raise reader.malformed("config mask sets a bit the v1 format does not define")
    priority_fee = mask & _V1_PRIORITY_FEE_BITS
    if priority_fee not in (0, _V1_PRIORITY_FEE_BITS):
        raise reader.malformed("config mask sets only one of the two priority fee bits")
    recent_blockhash = reader.take(32)
    instruction_count = reader.byte()
    address_count = reader.byte()
    account_keys = reader.take(address_count * _ADDRESS_BYTES)
    config_bytes = (0 if priority_fee == 0 else 8) + 4 * ((mask >> 2) & 0b111).bit_count()
    reader.take(config_bytes)
    headers = reader.take(instruction_count * 4)
    first_instruction: tuple[int, bytes] | None = None
    for start in range(0, len(headers), 4):
        program_index, accounts = headers[start], headers[start + 1]
        data_length = int.from_bytes(headers[start + 2 : start + 4], "little")
        payload = reader.take(accounts + data_length)
        if first_instruction is None:
            first_instruction = (program_index, payload[accounts:])
    signature_count = required_signatures
    signatures = reader.take(signature_count * _SIGNATURE_BYTES)
    reader.finish()
    return _finish_signatures(
        TransactionFormat.V1,
        len(data),
        signature_count,
        signature_count,
        signatures,
        _MessageFacts(recent_blockhash, account_keys, first_instruction),
    )


def _finish_signatures(
    format_: TransactionFormat,
    size: int,
    required: int,
    present: int,
    signatures: bytes,
    message: _MessageFacts,
) -> CheckedTransaction:
    if required != present:
        raise SwqosCheckError(
            CheckErrorKind.SIGNATURE_COUNT_MISMATCH, required=required, present=present
        )
    if required == 0:
        raise SwqosCheckError(
            CheckErrorKind.MALFORMED,
            format=format_,
            reason="the message requires no signatures, so there is no fee payer",
        )
    for index in range(present):
        signature = signatures[index * _SIGNATURE_BYTES : (index + 1) * _SIGNATURE_BYTES]
        if not any(signature):
            raise SwqosCheckError(CheckErrorKind.EMPTY_SIGNATURE, index=index)
    return CheckedTransaction(
        format=format_,
        size=size,
        signature_count=present,
        signature=_base58_encode(signatures[:_SIGNATURE_BYTES]),
        recent_blockhash=_base58_encode(message.recent_blockhash),
        uses_durable_nonce=message.uses_durable_nonce(),
    )
