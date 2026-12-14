"""Reads whether a sent transaction landed, through the Solana JSON-RPC client
(`getSignatureStatuses` and `isBlockhashValid`, reads only).

Importing this module needs no extra: it reads over HTTP, not QUIC.
"""

from __future__ import annotations

import asyncio
import math
from dataclasses import dataclass
from enum import StrEnum
from typing import TYPE_CHECKING

from ..errors import ErpcError
from ._check import CheckedTransaction
from ._client import SendReceipt
from ._errors import ConfirmErrorKind, SwqosConfirmError

if TYPE_CHECKING:
    from ..client import SolanaClient
    from ..types import JsonValue

_EXPIRY_PROOF_SLOTS = 150
"""The most slots the status read that finds no transaction may follow the last read that
found its blockhash valid, for the missing status to show that it never landed:
`MAX_RECENT_BLOCKHASHES` (the roots a status cache keeps) minus `MAX_PROCESSING_AGE` (the
blocks a blockhash stays valid), from `solana-clock`."""

_GET_SIGNATURE_STATUSES = "getSignatureStatuses"
_IS_BLOCKHASH_VALID = "isBlockhashValid"


class SwqosCommitment(StrEnum):
    """Commitment level a landing must reach."""

    PROCESSED = "processed"
    """Processed by the node the RPC reads from."""
    CONFIRMED = "confirmed"
    """Voted on by a supermajority."""
    FINALIZED = "finalized"
    """Rooted."""


_RANK = {
    SwqosCommitment.PROCESSED: 0,
    SwqosCommitment.CONFIRMED: 1,
    SwqosCommitment.FINALIZED: 2,
}


def _is_seconds(value: object) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value >= 0
    )


@dataclass(frozen=True, slots=True)
class ConfirmOptions:
    """Options for `swqos_confirm`. Times are seconds."""

    commitment: SwqosCommitment = SwqosCommitment.CONFIRMED
    """Level the landing must reach (default confirmed)."""
    timeout: float = 90.0
    """Total time to keep reading (default 90 seconds). An expired blockhash can be proven
    only once the finalized bank is more than 150 blocks past the blockhash's block, so a
    shorter timeout usually ends in `TimedOut` before expiry can be shown."""
    poll_interval: float = 0.4
    """Time between reads (default 400 milliseconds)."""
    initial_timeout: float = 5.0
    """Time from the first read during which a blockhash the RPC does not know is not taken
    as expired (default 5 seconds). The RPC node can trail the node the blockhash was
    fetched from."""

    def __post_init__(self) -> None:
        # A negative or non-finite time would make the read end at once or never.
        object.__setattr__(self, "commitment", SwqosCommitment(self.commitment))
        for name in ("timeout", "poll_interval", "initial_timeout"):
            if not _is_seconds(getattr(self, name)):
                raise ValueError(f"{name} must be a finite number of seconds, zero or more")


@dataclass(frozen=True, slots=True)
class Landed:
    """The transaction landed and succeeded."""

    slot: int
    """Slot it landed in."""
    commitment: SwqosCommitment
    """Commitment it has reached."""


@dataclass(frozen=True, slots=True)
class Failed:
    """The transaction landed and failed; its fee was charged."""

    slot: int
    """Slot it landed in."""
    commitment: SwqosCommitment
    """Commitment it has reached."""
    error: JsonValue
    """The transaction error as the RPC returned it."""


@dataclass(frozen=True, slots=True)
class BlockhashExpired:
    """Its blockhash expired and it never landed; it can no longer land.

    Reported only when this read never saw the transaction and, in this order: a read at
    processed commitment found the blockhash valid, a later read found it expired in the
    finalized bank, and the status read that follows, searching transaction history, found
    no status. The finalized bank is never abandoned and every later block is built on it,
    so a blockhash expired there stays expired, and a landing before it is in the
    transaction history or the RPC's recent status cache. Each read can be answered by a
    different RPC node, so the banks must be no older than the read before, and the status
    read at most 150 slots after the last valid read. Until then the read goes on, and it
    ends in `TimedOut` if time runs out first, as it does when the blockhash is already
    expired when the read starts.

    This assumes the RPC node has caught up with the cluster's finalized chain.

    Never reported for a durable-nonce transaction, which can land until its nonce
    advances; reading one ends in `TimedOut` instead.
    """


@dataclass(frozen=True, slots=True)
class TimedOut:
    """Time ran out before any of the above."""

    seen_in_slot: int | None
    """The slot it was seen in below the requested commitment, if any."""


Landing = Landed | Failed | BlockhashExpired | TimedOut
"""What a landing read found."""


@dataclass(frozen=True, slots=True)
class LandingQuery:
    """The signature and blockhash a landing read needs."""

    signature: str
    """First signature in base58."""
    recent_blockhash: str
    """Recent blockhash in base58."""
    uses_durable_nonce: bool
    """Whether the transaction uses a durable nonce (`CheckedTransaction.uses_durable_nonce`);
    its blockhash field is then the nonce value and is not read for expiry."""

    @classmethod
    def from_transaction(cls, transaction: CheckedTransaction) -> LandingQuery:
        return cls(
            signature=transaction.signature,
            recent_blockhash=transaction.recent_blockhash,
            uses_durable_nonce=transaction.uses_durable_nonce,
        )

    @classmethod
    def from_receipt(cls, receipt: SendReceipt) -> LandingQuery:
        return cls.from_transaction(receipt.transaction)


def _proves_expiry(valid_at: int, finalized_at: int, status_at: int) -> bool:
    """Whether reads that found the blockhash valid at processed commitment in the bank at
    `valid_at`, then expired in the finalized bank at `finalized_at`, and then, searching
    transaction history, no status for the transaction in the bank at `status_at`, show that
    it never landed and can no longer land. Each read can be answered by a different RPC
    node, so the banks must be in that order, and the status read at most
    `_EXPIRY_PROOF_SLOTS` after the valid read."""
    return valid_at <= finalized_at <= status_at and status_at <= valid_at + _EXPIRY_PROOF_SLOTS


@dataclass(frozen=True, slots=True)
class _Unknown:
    """No status, read from the bank at `slot`."""

    slot: int


@dataclass(frozen=True, slots=True)
class _Seen:
    slot: int
    commitment: SwqosCommitment
    error: JsonValue | None


_Status = _Unknown | _Seen


def _slot(value: object) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return value
    return None


async def _read(solana: SolanaClient, method: str, params: list[JsonValue]) -> dict[str, JsonValue]:
    try:
        result: JsonValue = await solana.rpc.request(method, params).send()
    except ErpcError as error:
        raise SwqosConfirmError(ConfirmErrorKind.RPC, cause=error) from error
    if not isinstance(result, dict):
        raise SwqosConfirmError(ConfirmErrorKind.UNEXPECTED_RESPONSE, method=method)
    return result


async def _status(solana: SolanaClient, signature: str, history: bool) -> _Status:
    """The status of `signature`, searching transaction history when `history` is set."""
    method = _GET_SIGNATURE_STATUSES

    def unexpected() -> SwqosConfirmError:
        return SwqosConfirmError(ConfirmErrorKind.UNEXPECTED_RESPONSE, method=method)

    result = await _read(solana, method, [[signature], {"searchTransactionHistory": history}])
    values = result.get("value")
    if not isinstance(values, list) or not values:
        raise unexpected()
    status = values[0]
    if status is None:
        context = result.get("context")
        slot = _slot(context.get("slot")) if isinstance(context, dict) else None
        if slot is None:
            raise unexpected()
        return _Unknown(slot)
    if not isinstance(status, dict):
        raise unexpected()
    slot = _slot(status.get("slot"))
    name = status.get("confirmationStatus")
    if slot is None or not isinstance(name, str):
        raise unexpected()
    try:
        commitment = SwqosCommitment(name)
    except ValueError:
        raise unexpected() from None
    return _Seen(slot, commitment, status.get("err"))


async def _blockhash_valid(
    solana: SolanaClient, blockhash: str, commitment: SwqosCommitment
) -> tuple[bool, int]:
    """Whether `blockhash` is valid in the bank at `commitment`, and the slot of that bank."""
    method = _IS_BLOCKHASH_VALID
    result = await _read(solana, method, [blockhash, {"commitment": commitment.value}])
    context = result.get("context")
    valid = result.get("value")
    slot = _slot(context.get("slot")) if isinstance(context, dict) else None
    if not isinstance(valid, bool) or slot is None:
        raise SwqosConfirmError(ConfirmErrorKind.UNEXPECTED_RESPONSE, method=method)
    return valid, slot


async def swqos_confirm(
    solana: SolanaClient,
    receipt: SendReceipt | CheckedTransaction | LandingQuery,
    options: ConfirmOptions | None = None,
) -> Landing:
    """Reads whether a transaction sent through SWQoS Premium landed, until it lands, fails,
    its blockhash expires, or `options.timeout` passes.

    `receipt` is what `Swqos.send` returned, the `CheckedTransaction` the pre-send check
    read, or a `LandingQuery`.

    Only reads (`getSignatureStatuses`, `isBlockhashValid`) are made; the transaction is
    never sent again. An RPC error ends the read as `SwqosConfirmError`. The blockhash is
    read only for a transaction that does not use a durable nonce, only once
    `options.initial_timeout` has passed, and only while the transaction has not been seen.
    It counts as expired only after a read at processed commitment found it valid, a later
    read found it expired in the finalized bank, and the status read that follows,
    searching transaction history (`searchTransactionHistory: true`), found no status, from
    banks in that order with the status read at most 150 slots after the last valid read
    (`BlockhashExpired`). This assumes the RPC node has caught up with the cluster's
    finalized chain. That status read needs an RPC that keeps transaction history; one that
    does not answers it with an error, which ends the read. A status it finds is reported
    like any other.
    """
    options = options or ConfirmOptions()
    if isinstance(receipt, SendReceipt):
        query = LandingQuery.from_receipt(receipt)
    elif isinstance(receipt, CheckedTransaction):
        query = LandingQuery.from_transaction(receipt)
    else:
        query = receipt
    loop = asyncio.get_running_loop()
    started = loop.time()
    deadline = started + options.timeout
    seen_in_slot: int | None = None
    valid_at_slot: int | None = None

    def settle(status: _Status) -> Landed | Failed | None:
        """The landing `status` reports once it has reached the wanted commitment; a status
        below it is kept in `seen_in_slot`."""
        nonlocal seen_in_slot
        if not isinstance(status, _Seen):
            return None
        if _RANK[status.commitment] < _RANK[options.commitment]:
            seen_in_slot = status.slot
            return None
        if status.error is None:
            return Landed(status.slot, status.commitment)
        return Failed(status.slot, status.commitment, status.error)

    while True:
        landing = settle(await _status(solana, query.signature, False))
        if landing is not None:
            return landing
        if (
            seen_in_slot is None
            and not query.uses_durable_nonce
            and loop.time() - started >= options.initial_timeout
        ):
            blockhash = query.recent_blockhash
            valid, read_at = await _blockhash_valid(solana, blockhash, SwqosCommitment.PROCESSED)
            if valid:
                valid_at_slot = read_at
            elif valid_at_slot is not None:
                finalized_valid, finalized_at = await _blockhash_valid(
                    solana, blockhash, SwqosCommitment.FINALIZED
                )
                # Only a status read that can complete the proof is made.
                if not finalized_valid and _proves_expiry(
                    valid_at_slot, finalized_at, finalized_at
                ):
                    # It may have landed just before the blockhash expired, or have left
                    # the RPC's recent status cache.
                    status = await _status(solana, query.signature, True)
                    if isinstance(status, _Unknown) and _proves_expiry(
                        valid_at_slot, finalized_at, status.slot
                    ):
                        return BlockhashExpired()
                    landing = settle(status)
                    if landing is not None:
                        return landing
        following = loop.time() + options.poll_interval
        if following >= deadline:
            return TimedOut(seen_in_slot)
        await asyncio.sleep(options.poll_interval)
