"""The Solana curve check and the derived accounts of a local build."""

from __future__ import annotations

import pytest

from erpc_sdk.bridge import SOLANA_SWIFT_PROGRAM
from erpc_sdk.bridge_local._address import (
    _ED25519_P,
    _associated_token_address,
    _canonical_solana_address,
    _find_program_address,
    _is_on_curve_zip215,
)
from erpc_sdk.bridge_local._types import _LocalValidationError


def test_native_edwards_zip215_and_pda_vectors() -> None:
    identity = b"\x01" + b"\0" * 31
    sign_one_at_x_zero = b"\x01" + b"\0" * 30 + b"\x80"
    noncanonical_y = (_ED25519_P + 1).to_bytes(32, "little")
    invalid_square_root = (2).to_bytes(32, "little")
    assert _is_on_curve_zip215(identity)
    assert _is_on_curve_zip215(sign_one_at_x_zero)
    assert _is_on_curve_zip215(noncanonical_y)
    assert not _is_on_curve_zip215(invalid_square_root)

    program = SOLANA_SWIFT_PROGRAM
    derived, bump = _find_program_address((b"seed",), program)
    assert _canonical_solana_address(derived) == derived
    assert 0 <= bump <= 255
    with pytest.raises(_LocalValidationError):
        _find_program_address((b"x" * 33,), program)
    with pytest.raises(_LocalValidationError):
        _find_program_address((b"x",) * 17, program)

    assert _associated_token_address(
        "HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b",
        "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr",
        False,
    ) == "7NtwRbkiepv2SwCPA3JRVLw1VYzDgf9nGThFqH5RGn2W"
