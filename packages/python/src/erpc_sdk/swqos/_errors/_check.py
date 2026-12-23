"""A transaction that is refused before it is sent."""

from __future__ import annotations

from enum import StrEnum
from typing import TYPE_CHECKING

from ._base import SwqosError, _require

if TYPE_CHECKING:
    from .._check import TransactionFormat


class CheckErrorKind(StrEnum):
    """The names used in the shared check vectors."""

    TRUNCATED = "truncated"
    TRAILING_BYTES = "trailing_bytes"
    TOO_LARGE = "too_large"
    SIGNATURE_COUNT_MISMATCH = "signature_count_mismatch"
    EMPTY_SIGNATURE = "empty_signature"
    UNSUPPORTED_FORMAT = "unsupported_format"
    MALFORMED = "malformed"


_CHECK_NEEDS: dict[CheckErrorKind, tuple[str, ...]] = {
    CheckErrorKind.TRAILING_BYTES: ("extra",),
    CheckErrorKind.TOO_LARGE: ("size", "limit"),
    CheckErrorKind.SIGNATURE_COUNT_MISMATCH: ("required", "present"),
    CheckErrorKind.EMPTY_SIGNATURE: ("index",),
    CheckErrorKind.UNSUPPORTED_FORMAT: ("first_byte",),
    CheckErrorKind.MALFORMED: ("reason",),
}

_CHECK_NEXT_STEPS: dict[CheckErrorKind, str] = {
    CheckErrorKind.TRUNCATED: (
        "Pass exactly the serialized signed transaction bytes (decode base64 or base58 first)."
    ),
    CheckErrorKind.TRAILING_BYTES: (
        "Pass exactly the serialized signed transaction bytes (decode base64 or base58 first)."
    ),
    CheckErrorKind.MALFORMED: (
        "Pass exactly the serialized signed transaction bytes (decode base64 or base58 first)."
    ),
    CheckErrorKind.TOO_LARGE: (
        "Shrink the transaction below the limit: fewer instructions or accounts, "
        "or a v0 lookup table."
    ),
    CheckErrorKind.SIGNATURE_COUNT_MISMATCH: (
        "Sign the transaction with every required signer before sending."
    ),
    CheckErrorKind.EMPTY_SIGNATURE: (
        "Sign the transaction with every required signer before sending."
    ),
    CheckErrorKind.UNSUPPORTED_FORMAT: "Serialize the transaction as legacy, v0, or v1.",
}


class SwqosCheckError(SwqosError):
    """The transaction failed the pre-send check; nothing was sent."""

    kind: CheckErrorKind
    format: TransactionFormat | None
    extra: int | None
    size: int | None
    limit: int | None
    required: int | None
    present: int | None
    index: int | None
    first_byte: int | None
    reason: str | None

    def __init__(
        self,
        kind: CheckErrorKind,
        *,
        format: TransactionFormat | None = None,
        extra: int | None = None,
        size: int | None = None,
        limit: int | None = None,
        required: int | None = None,
        present: int | None = None,
        index: int | None = None,
        first_byte: int | None = None,
        reason: str | None = None,
    ) -> None:
        self.kind = kind
        self.format = format
        self.extra = extra
        self.size = size
        self.limit = limit
        self.required = required
        self.present = present
        self.index = index
        self.first_byte = first_byte
        self.reason = reason
        _require(kind, _CHECK_NEEDS.get(kind, ()), self.__dict__)
        super().__init__()

    def _describe(self) -> str:
        suffix = f" ({self.format})" if self.format is not None else ""
        match self.kind:
            case CheckErrorKind.TRUNCATED:
                return f"the transaction bytes end early{suffix}"
            case CheckErrorKind.TRAILING_BYTES:
                return f"{self.extra} bytes follow the end of the transaction{suffix}"
            case CheckErrorKind.TOO_LARGE:
                assert self.size is not None and self.limit is not None
                return (
                    f"the transaction is {self.size} bytes, {self.size - self.limit} over "
                    f"the {self.limit}-byte limit{suffix}"
                )
            case CheckErrorKind.SIGNATURE_COUNT_MISMATCH:
                return (
                    f"the message requires {self.required} signatures "
                    f"but {self.present} are present"
                )
            case CheckErrorKind.EMPTY_SIGNATURE:
                return f"signature {self.index} is all zero"
            case CheckErrorKind.UNSUPPORTED_FORMAT:
                assert self.first_byte is not None
                return f"version byte 0x{self.first_byte:02x} is not a supported transaction format"
            case CheckErrorKind.MALFORMED:
                return f"the transaction is malformed: {self.reason}{suffix}"

    def next_step(self) -> str:
        return _CHECK_NEXT_STEPS[self.kind]
