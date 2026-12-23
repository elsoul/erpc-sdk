"""Base58, and the shape of a serialized Solana transaction."""

from __future__ import annotations

import base64
import binascii

from ._errors import BridgeError, BridgeErrorCode, _fail
from ._request import BASE58_ALPHABET, BASE58_INDEX, MAX_SAFE_INTEGER, _require_string


def _base58_decode(value: object, expected_bytes: int, code: BridgeErrorCode) -> bytes:
    text = _require_string(value, code)
    if not text or len(text) > expected_bytes * 2 or any(c not in BASE58_INDEX for c in text):
        _fail(code)
    number = 0
    for character in text:
        number = number * 58 + BASE58_INDEX[character]
    raw = number.to_bytes(max(1, (number.bit_length() + 7) // 8), "big")
    leading_zeroes = len(text) - len(text.lstrip("1"))
    if number == 0:
        raw = b""
    result = b"\0" * leading_zeroes + raw
    if len(result) != expected_bytes or _base58_encode(result) != text:
        _fail(code)
    return result


def _base58_encode(value: bytes) -> str:
    leading_zeroes = len(value) - len(value.lstrip(b"\0"))
    number = int.from_bytes(value, "big")
    if number == 0:
        return "1" * leading_zeroes
    chars: list[str] = []
    while number:
        number, remainder = divmod(number, 58)
        chars.append(BASE58_ALPHABET[remainder])
    return "1" * leading_zeroes + "".join(reversed(chars))


def _is_canonical_solana_address(value: object) -> bool:
    if not isinstance(value, str):
        return False
    try:
        _base58_decode(value, 32, BridgeErrorCode.INVALID_ARGUMENT)
    except BridgeError:
        return False
    return True


def _read_shortvec(data: bytes, cursor: list[int], maximum: int, code: BridgeErrorCode) -> int:
    value = 0
    shift = 0
    for count in range(5):
        if cursor[0] >= len(data):
            _fail(code)
        byte = data[cursor[0]]
        cursor[0] += 1
        payload = byte & 0x7F
        if shift >= 28 or payload > MAX_SAFE_INTEGER // (1 << shift):
            _fail(code)
        value += payload << shift
        if (byte & 0x80) == 0:
            if count > 0 and payload == 0:
                _fail(code)
            if value > maximum:
                _fail(code)
            return value
        shift += 7
    _fail(code)


def _read_bytes(data: bytes, cursor: list[int], count: int, code: BridgeErrorCode) -> bytes:
    if count < 0 or cursor[0] + count > len(data):
        _fail(code)
    result = data[cursor[0] : cursor[0] + count]
    cursor[0] += count
    return result


def _validate_solana_transaction(value: object, fee_payer: str) -> str:
    encoded = _require_string(value, BridgeErrorCode.BUILD_INVALID)
    decode_failed = False
    try:
        decoded = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        decode_failed = True
        decoded = b""
    if decode_failed:
        _fail(BridgeErrorCode.BUILD_INVALID)
    if base64.b64encode(decoded).decode("ascii") != encoded:
        _fail(BridgeErrorCode.BUILD_INVALID)
    if not decoded or len(decoded) > 1232:
        _fail(BridgeErrorCode.BUILD_INVALID)
    cursor = [0]
    signature_count = _read_shortvec(decoded, cursor, 1, BridgeErrorCode.BUILD_INVALID)
    if signature_count != 1 or any(
        byte != 0 for byte in _read_bytes(decoded, cursor, 64, BridgeErrorCode.BUILD_INVALID)
    ):
        _fail(BridgeErrorCode.BUILD_INVALID)
    if _read_bytes(decoded, cursor, 1, BridgeErrorCode.BUILD_INVALID) != b"\x80":
        _fail(BridgeErrorCode.BUILD_INVALID)
    required_signatures = _read_bytes(decoded, cursor, 1, BridgeErrorCode.BUILD_INVALID)[0]
    readonly_signed = _read_bytes(decoded, cursor, 1, BridgeErrorCode.BUILD_INVALID)[0]
    readonly_unsigned = _read_bytes(decoded, cursor, 1, BridgeErrorCode.BUILD_INVALID)[0]
    if required_signatures != 1 or readonly_signed != 0:
        _fail(BridgeErrorCode.BUILD_INVALID)
    static_key_count = _read_shortvec(decoded, cursor, 64, BridgeErrorCode.BUILD_INVALID)
    if static_key_count == 0 or readonly_unsigned >= static_key_count:
        _fail(BridgeErrorCode.BUILD_INVALID)
    static_keys = _read_bytes(decoded, cursor, static_key_count * 32, BridgeErrorCode.BUILD_INVALID)
    payer = _base58_decode(fee_payer, 32, BridgeErrorCode.BUILD_INVALID)
    if static_keys[:32] != payer:
        _fail(BridgeErrorCode.BUILD_INVALID)
    _read_bytes(decoded, cursor, 32, BridgeErrorCode.BUILD_INVALID)
    instruction_count = _read_shortvec(decoded, cursor, 64, BridgeErrorCode.BUILD_INVALID)
    largest_account_index = -1
    for _ in range(instruction_count):
        largest_account_index = max(
            largest_account_index,
            _read_bytes(decoded, cursor, 1, BridgeErrorCode.BUILD_INVALID)[0],
        )
        account_count = _read_shortvec(decoded, cursor, 64, BridgeErrorCode.BUILD_INVALID)
        account_indices = _read_bytes(decoded, cursor, account_count, BridgeErrorCode.BUILD_INVALID)
        if account_indices:
            largest_account_index = max(largest_account_index, max(account_indices))
        data_length = _read_shortvec(decoded, cursor, 1024, BridgeErrorCode.BUILD_INVALID)
        _read_bytes(decoded, cursor, data_length, BridgeErrorCode.BUILD_INVALID)
    lookup_count = _read_shortvec(decoded, cursor, 32, BridgeErrorCode.BUILD_INVALID)
    loaded_address_count = 0
    for _ in range(lookup_count):
        _read_bytes(decoded, cursor, 32, BridgeErrorCode.BUILD_INVALID)
        writable_count = _read_shortvec(decoded, cursor, 64, BridgeErrorCode.BUILD_INVALID)
        _read_bytes(decoded, cursor, writable_count, BridgeErrorCode.BUILD_INVALID)
        readonly_count = _read_shortvec(decoded, cursor, 64, BridgeErrorCode.BUILD_INVALID)
        _read_bytes(decoded, cursor, readonly_count, BridgeErrorCode.BUILD_INVALID)
        loaded_address_count += writable_count + readonly_count
        if loaded_address_count > 256:
            _fail(BridgeErrorCode.BUILD_INVALID)
    if (
        largest_account_index >= static_key_count + loaded_address_count
        or cursor[0] != len(decoded)
    ):
        _fail(BridgeErrorCode.BUILD_INVALID)
    return encoded
