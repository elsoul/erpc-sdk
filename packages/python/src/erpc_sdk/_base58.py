"""Base58, the text form of Solana's addresses, signatures, and hashes."""

from __future__ import annotations

from typing import Final

BASE58_ALPHABET: Final = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
BASE58_INDEX: Final = {character: index for index, character in enumerate(BASE58_ALPHABET)}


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
