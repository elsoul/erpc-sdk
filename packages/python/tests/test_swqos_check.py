from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from erpc_sdk.swqos import (
    CheckedTransaction,
    SwqosCheckError,
    TransactionFormat,
    check_transaction,
)

_ROOT = Path(__file__).resolve().parents[3]
_VECTORS: list[dict[str, Any]] = json.loads(
    (_ROOT / "registry" / "swqos-check-vectors.json").read_text()
)["vectors"]

# The shared vectors name their fields in camelCase.
_OK_FIELDS = {
    "format": "format",
    "size": "size",
    "signatureCount": "signature_count",
    "firstSignature": "signature",
    "recentBlockhash": "recent_blockhash",
    "usesDurableNonce": "uses_durable_nonce",
}
_ERROR_FIELDS = {
    "format": "format",
    "extra": "extra",
    "size": "size",
    "limit": "limit",
    "required": "required",
    "present": "present",
    "index": "index",
    "firstByte": "first_byte",
}


def _vector(name: str) -> bytes:
    return bytes.fromhex(next(entry["hex"] for entry in _VECTORS if entry["name"] == name))


def test_the_shared_vectors_hold_every_case_this_check_must_answer() -> None:
    assert len(_VECTORS) >= 29


@pytest.mark.parametrize("entry", _VECTORS, ids=[entry["name"] for entry in _VECTORS])
def test_pre_send_check_matches_the_shared_vector(entry: dict[str, Any]) -> None:
    transaction = bytes.fromhex(entry["hex"])
    expected = entry["expected"]

    if "ok" in expected:
        checked = check_transaction(transaction)
        assert isinstance(checked, CheckedTransaction)
        for name, value in expected["ok"].items():
            assert getattr(checked, _OK_FIELDS[name]) == value, name
        return

    with pytest.raises(SwqosCheckError) as caught:
        check_transaction(transaction)
    error = caught.value
    fields = expected["error"]
    assert error.kind == fields["kind"]
    for name, value in fields.items():
        if name != "kind":
            assert getattr(error, _ERROR_FIELDS[name]) == value, name
    # The vectors leave `format` out when the format was not yet known.
    if "format" not in fields:
        assert error.format is None


def test_check_transaction_takes_any_bytes_like_and_refuses_text() -> None:
    transaction = _vector("legacy_valid")

    assert check_transaction(bytearray(transaction)).format is TransactionFormat.LEGACY
    assert check_transaction(memoryview(transaction)).size == len(transaction)
    with pytest.raises(TypeError):
        check_transaction(transaction.hex())  # type: ignore[arg-type]
