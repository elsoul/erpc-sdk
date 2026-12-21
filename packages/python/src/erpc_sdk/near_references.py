"""How a caller names a NEAR block, chunk, epoch, transaction, access key or wait status."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import TypeAlias

from ._service_rpc import Selector
from .errors import ErpcConfigError

U64_MAX = 18_446_744_073_709_551_615

NearBlockId: TypeAlias = str | int


class NearFinality(StrEnum):
    FINAL = "final"
    OPTIMISTIC = "optimistic"


class NearWaitUntil(StrEnum):
    """How far a transaction must have run before the node answers."""

    NONE = "NONE"
    INCLUDED = "INCLUDED"
    EXECUTED_OPTIMISTIC = "EXECUTED_OPTIMISTIC"
    INCLUDED_FINAL = "INCLUDED_FINAL"
    EXECUTED = "EXECUTED"
    FINAL = "FINAL"


def _is_text(value: object) -> bool:
    return (
        isinstance(value, str)
        and value != ""
        and not any(ord(item) < 0x20 or ord(item) == 0x7F for item in value)
    )


def _text(value: object, label: str) -> str:
    if not isinstance(value, str) or not _is_text(value):
        raise ErpcConfigError(f"NEAR {label} must be a non-empty string")
    return value


def _unsigned(value: object, label: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= U64_MAX:
        raise ErpcConfigError(f"NEAR {label} must be an unsigned integer")
    return value


def _block_id(value: object) -> str | int:
    if isinstance(value, int):
        return _unsigned(value, "block height")
    return _text(value, "block hash")


def _require_one(label: str, *forms: bool) -> None:
    if sum(forms) != 1:
        raise ErpcConfigError(f"NEAR {label} reference requires exactly one selector")


@dataclass(frozen=True, slots=True)
class NearBlockReference:
    """Exactly one NEAR finality or block ID selector."""

    finality: NearFinality | str | None = None
    block_id: NearBlockId | None = None

    def __post_init__(self) -> None:
        if self.finality is not None and self.block_id is not None:
            raise ErpcConfigError("NEAR block reference requires exactly one selector")
        if self.finality is not None:
            try:
                finality = NearFinality(self.finality)
            except (TypeError, ValueError):
                raise ErpcConfigError("NEAR finality is invalid") from None
            object.__setattr__(self, "finality", finality)

    @classmethod
    def final(cls) -> NearBlockReference:
        return cls(finality=NearFinality.FINAL)

    @classmethod
    def optimistic(cls) -> NearBlockReference:
        return cls(finality=NearFinality.OPTIMISTIC)

    @classmethod
    def height(cls, value: int) -> NearBlockReference:
        return cls(block_id=_unsigned(value, "block height"))

    @classmethod
    def hash(cls, value: str) -> NearBlockReference:
        return cls(block_id=_text(value, "block hash"))

    def to_params(self) -> dict[str, str | int]:
        _require_one("block", self.finality is not None, self.block_id is not None)
        if self.finality is not None:
            return {"finality": NearFinality(self.finality).value}
        return {"block_id": _block_id(self.block_id)}


@dataclass(frozen=True, slots=True)
class NearChunkReference:
    """One chunk, by its own hash or by its block and shard."""

    chunk_id: str | None = None
    block_id: NearBlockId | None = None
    shard_id: int | None = None

    def __post_init__(self) -> None:
        self.to_params()

    @classmethod
    def hash(cls, chunk_id: str) -> NearChunkReference:
        return cls(chunk_id=chunk_id)

    @classmethod
    def in_block(cls, block_id: NearBlockId, shard_id: int) -> NearChunkReference:
        return cls(block_id=block_id, shard_id=shard_id)

    def to_params(self) -> dict[str, str | int]:
        _require_one(
            "chunk",
            self.chunk_id is not None,
            self.block_id is not None or self.shard_id is not None,
        )
        if self.chunk_id is not None:
            return {"chunk_id": _text(self.chunk_id, "chunk hash")}
        return {
            "block_id": _block_id(self.block_id),
            "shard_id": _unsigned(self.shard_id, "shard ID"),
        }


@dataclass(frozen=True, slots=True)
class NearEpochReference:
    """One epoch, by its own hash or by a block inside it."""

    epoch_id: str | None = None
    block_id: NearBlockId | None = None

    def __post_init__(self) -> None:
        self.to_params()

    @classmethod
    def hash(cls, epoch_id: str) -> NearEpochReference:
        return cls(epoch_id=epoch_id)

    @classmethod
    def of_block(cls, block_id: NearBlockId) -> NearEpochReference:
        return cls(block_id=block_id)

    def to_params(self) -> dict[str, str | int]:
        _require_one("epoch", self.epoch_id is not None, self.block_id is not None)
        if self.epoch_id is not None:
            return {"epoch_id": _text(self.epoch_id, "epoch hash")}
        return {"block_id": _block_id(self.block_id)}


@dataclass(frozen=True, slots=True)
class NearTransactionReference:
    """One transaction, by its hash and sender or as the signed bytes."""

    tx_hash: str | None = None
    sender_account_id: str | None = None
    signed_tx_base64: str | None = None

    def __post_init__(self) -> None:
        self.to_params()

    @classmethod
    def hash(cls, tx_hash: str, sender_account_id: str) -> NearTransactionReference:
        return cls(tx_hash=tx_hash, sender_account_id=sender_account_id)

    @classmethod
    def signed(cls, signed_tx_base64: str) -> NearTransactionReference:
        return cls(signed_tx_base64=signed_tx_base64)

    def to_params(self) -> dict[str, str | int]:
        _require_one(
            "transaction",
            self.tx_hash is not None or self.sender_account_id is not None,
            self.signed_tx_base64 is not None,
        )
        if self.signed_tx_base64 is not None:
            return {"signed_tx_base64": _text(self.signed_tx_base64, "signed transaction")}
        return {
            "tx_hash": _text(self.tx_hash, "transaction hash"),
            "sender_account_id": _text(self.sender_account_id, "account ID"),
        }


@dataclass(frozen=True, slots=True)
class NearAccessKeyReference:
    """One access key of one account."""

    account_id: str
    public_key: str

    def __post_init__(self) -> None:
        self.to_params()

    def to_params(self) -> dict[str, str | int]:
        return {
            "account_id": _text(self.account_id, "account ID"),
            "public_key": _text(self.public_key, "public key"),
        }


_Reference: TypeAlias = (
    NearBlockReference
    | NearChunkReference
    | NearEpochReference
    | NearTransactionReference
    | NearAccessKeyReference
)


def reference_params(expected: type[_Reference], value: object) -> dict[str, str | int]:
    # A subclass could add request members of its own, so only the exact type is read.
    if type(value) is not expected:
        raise ErpcConfigError(f"A {expected.__name__} is required")
    return value.to_params()


def _select(expected: type[_Reference]) -> Selector:
    return lambda _, value: reference_params(expected, value)


def _select_integer(name: str, value: object) -> Mapping[str, object]:
    return {} if value is None else {name: _unsigned(value, name)}


def _select_access_keys(name: str, value: object) -> Mapping[str, object]:
    if not isinstance(value, Sequence) or isinstance(value, str):
        raise ErpcConfigError("A list of NearAccessKeyReference is required")
    return {name: [reference_params(NearAccessKeyReference, item) for item in value]}


def _select_block_id(name: str, value: object) -> Mapping[str, object]:
    # The node reads an explicit null as the latest block.
    return {name: None if value is None else _block_id(value)}


def _select_epoch(_: str, value: object) -> Mapping[str, object]:
    return {"latest": None} if value is None else reference_params(NearEpochReference, value)


def _select_wait_until(name: str, value: object) -> Mapping[str, object]:
    if value is None:
        return {}
    try:
        return {name: NearWaitUntil(str(value)).value}
    except ValueError:
        raise ErpcConfigError("NEAR wait status is invalid") from None


NEAR_SELECTORS: Mapping[str, Selector] = {
    "integer": _select_integer,
    "near-access-keys": _select_access_keys,
    "near-block": _select(NearBlockReference),
    "near-block-id": _select_block_id,
    "near-chunk": _select(NearChunkReference),
    "near-epoch": _select_epoch,
    "near-transaction": _select(NearTransactionReference),
    "near-wait-until": _select_wait_until,
}
