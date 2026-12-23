"""Addresses of both chains, 64-bit amounts, and derived Solana accounts."""

from __future__ import annotations

from collections.abc import Sequence

from ..bridge._errors import BridgeError, BridgeErrorCode
from ..bridge._request import ETHEREUM_CHAIN_ID
from ..bridge._wire import _base58_decode, _base58_encode
from ._encoding import _concat, _hex_to_bytes, _local_invalid
from ._types import (
    EVM_ADDRESS_RE,
    SOLANA_ASSOCIATED_TOKEN_PROGRAM,
    SOLANA_TOKEN_PROGRAM,
    UINT64_MAX,
    UINT64_RE,
)


def _normalize_evm_address(value: object) -> str:
    if not isinstance(value, str) or EVM_ADDRESS_RE.fullmatch(value) is None:
        _local_invalid()
    if value.lower() == "0x" + "0" * 40:
        _local_invalid()
    return value.lower()


def _base58_decode_local(value: object) -> bytes:
    if not isinstance(value, str) or not value:
        _local_invalid()
    try:
        return _base58_decode(value, 32, BridgeErrorCode.INVALID_ARGUMENT)
    except BridgeError:
        _local_invalid()


def _base58_encode_local(value: bytes) -> str:
    return _base58_encode(value)


def _canonical_solana_address(value: object) -> str:
    if not isinstance(value, str):
        _local_invalid()
    raw = _base58_decode_local(value)
    if len(raw) != 32 or _base58_encode_local(raw) != value:
        _local_invalid()
    return value


def _uint64(value: object, *, positive: bool = False) -> int:
    if not isinstance(value, str) or len(value) > 20 or UINT64_RE.fullmatch(value) is None:
        _local_invalid()
    parsed = int(value, 10)
    if parsed > UINT64_MAX or (positive and parsed == 0):
        _local_invalid()
    return parsed


def _word_address(value: str) -> bytes:
    return b"\0" * 12 + _hex_to_bytes(_normalize_evm_address(value))


def _native_address_bytes(value: str, chain_id: str) -> bytes:
    if chain_id == ETHEREUM_CHAIN_ID:
        return _word_address(value)
    return _base58_decode_local(_canonical_solana_address(value))


# Field arithmetic below is only the bounded Edwards decompression predicate
# required for Solana PDA/ATA derivation.  It does not implement signing or
# signature verification.
_ED25519_P = (1 << 255) - 19
_ED25519_D = (-121665 * pow(121666, _ED25519_P - 2, _ED25519_P)) % _ED25519_P
_ED25519_SQRT_M1 = pow(2, (_ED25519_P - 1) // 4, _ED25519_P)


def _is_on_curve_zip215(value: bytes) -> bool:
    if len(value) != 32:
        return False
    encoded = int.from_bytes(value, "little")
    sign = encoded >> 255
    y = (encoded & ((1 << 255) - 1)) % _ED25519_P
    y_squared = (y * y) % _ED25519_P
    numerator = (y_squared - 1) % _ED25519_P
    denominator = (_ED25519_D * y_squared + 1) % _ED25519_P
    if denominator == 0:
        return False
    x_squared = numerator * pow(denominator, _ED25519_P - 2, _ED25519_P) % _ED25519_P
    x = pow(x_squared, (_ED25519_P + 3) // 8, _ED25519_P)
    if (x * x - x_squared) % _ED25519_P != 0:
        x = x * _ED25519_SQRT_M1 % _ED25519_P
    if (x * x - x_squared) % _ED25519_P != 0:
        return False
    if x != 0 and (x & 1) != sign:
        x = _ED25519_P - x
    # ZIP215 accepts the x=0/sign=1 encoding.  No subgroup or small-order
    # rejection is applied, matching native Solana public-key semantics.
    return True


def _find_program_address(seeds: Sequence[bytes], program_id: str) -> tuple[str, int]:
    if len(seeds) > 16 or any(len(seed) > 32 for seed in seeds):
        _local_invalid()
    program = _base58_decode_local(program_id)
    if len(program) != 32:
        _local_invalid()
    suffix = b"ProgramDerivedAddress"
    import hashlib

    for bump in range(255, -1, -1):
        candidate = hashlib.sha256(_concat(*seeds, bytes([bump]), program, suffix)).digest()
        if not _is_on_curve_zip215(candidate):
            return _base58_encode_local(candidate), bump
    _local_invalid()


def _associated_token_address(owner: str, mint: str, allow_owner_off_curve: bool) -> str:
    owner_bytes = _base58_decode_local(owner)
    mint_bytes = _base58_decode_local(mint)
    if len(owner_bytes) != 32 or len(mint_bytes) != 32:
        _local_invalid()
    if not allow_owner_off_curve and not _is_on_curve_zip215(owner_bytes):
        _local_invalid()
    return _find_program_address(
        (owner_bytes, _base58_decode_local(SOLANA_TOKEN_PROGRAM), mint_bytes),
        SOLANA_ASSOCIATED_TOKEN_PROGRAM,
    )[0]


def _normalize_local_address(value: object, chain_id: str) -> str:
    return (
        _normalize_evm_address(value)
        if chain_id == ETHEREUM_CHAIN_ID
        else _canonical_solana_address(value)
    )
