"""Bytes, hex, hashes, canonical JSON, and ABI words."""

from __future__ import annotations

import base64
import binascii
import json
import math
import re
from collections.abc import Mapping, Sequence
from typing import NoReturn

from Crypto.Hash import keccak

from ..bridge._request import UINT64_MAX
from ._types import MAX_SOLANA_SWAP_DATA_BYTES, _LocalValidationError


def _local_invalid(reason: str | None = None) -> NoReturn:
    raise _LocalValidationError(reason)


def _bytes_to_hex(value: bytes) -> str:
    return value.hex()


def _sha256_hex(value: bytes | str) -> str:
    import hashlib

    data = value.encode("utf-8") if isinstance(value, str) else value
    return hashlib.sha256(data).hexdigest()


def _keccak_hex(value: bytes) -> str:
    digest = keccak.new(digest_bits=256)
    digest.update(value)
    return digest.digest().hex()


def _concat(*parts: bytes) -> bytes:
    return b"".join(parts)


def _stable_json(value: object) -> str:
    if isinstance(value, Mapping):
        items = sorted(
            ((str(key), item) for key, item in value.items()),
            key=lambda entry: entry[0],
        )
        return "{" + ",".join(
            json.dumps(key, ensure_ascii=False, separators=(",", ":")) + ":" + _stable_json(item)
            for key, item in items
        ) + "}"
    if isinstance(value, list | tuple):
        return "[" + ",".join(_stable_json(item) for item in value) + "]"
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _clone_json(value: object) -> object:
    return json.loads(json.dumps(value, ensure_ascii=False, separators=(",", ":")))


def _hex_to_bytes(value: str) -> bytes:
    source = value[2:] if value.startswith("0x") else value
    if len(source) % 2 or re.fullmatch(r"[0-9a-fA-F]*", source) is None:
        _local_invalid()
    try:
        return bytes.fromhex(source)
    except ValueError:
        _local_invalid()


def _word_uint(value: int) -> bytes:
    if value < 0 or value >= 1 << 256:
        _local_invalid()
    return value.to_bytes(32, "big")


def _word_bytes32(value: bytes) -> bytes:
    if len(value) != 32:
        _local_invalid()
    return value


def _pad32(value: bytes) -> bytes:
    return value + b"\0" * ((-len(value)) % 32)


def _encode_abi_bytes(value: bytes) -> bytes:
    return _word_uint(len(value)) + _pad32(value)


def _encode_abi_with_dynamics(head: Sequence[bytes], dynamics: Sequence[bytes]) -> bytes:
    offset = (len(head) + len(dynamics)) * 32
    offsets: list[bytes] = []
    for value in dynamics:
        offsets.append(_word_uint(offset))
        offset += 32 + len(_pad32(value))
    return _concat(*head, *offsets, *(_encode_abi_bytes(value) for value in dynamics))


def _base64_decode_local(value: object, maximum_bytes: int = MAX_SOLANA_SWAP_DATA_BYTES) -> bytes:
    if not isinstance(value, str):
        _local_invalid()
    if len(value) > math.ceil(maximum_bytes * 4 / 3) + 4:
        _local_invalid()
    if re.fullmatch(
        r"(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?",
        value,
    ) is None:
        _local_invalid()
    try:
        decoded = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error):
        _local_invalid()
    if len(decoded) > maximum_bytes or base64.b64encode(decoded).decode("ascii") != value:
        _local_invalid()
    return decoded


def _write_uint16_be(value: int) -> bytes:
    if not isinstance(value, int) or isinstance(value, bool) or value < 0 or value > 0xFFFF:
        _local_invalid()
    return value.to_bytes(2, "big")


def _write_uint16_le(value: int) -> bytes:
    return _write_uint16_be(value)[::-1]


def _write_uint64_be(value: int) -> bytes:
    if value < 0 or value > UINT64_MAX:
        _local_invalid()
    return value.to_bytes(8, "big")


def _write_uint64_le(value: int) -> bytes:
    return _write_uint64_be(value)[::-1]


def _zero32() -> bytes:
    return b"\0" * 32


def _encode_shortvec(value: int) -> bytes:
    if not isinstance(value, int) or isinstance(value, bool) or value < 0 or value > 0xFFFF:
        _local_invalid()
    output = bytearray()
    current = value
    while True:
        element = current & 0x7F
        current >>= 7
        if current:
            element |= 0x80
        output.append(element)
        if not current:
            return bytes(output)
