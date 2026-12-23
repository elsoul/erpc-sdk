"""What a connection and a send tell the caller."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import TYPE_CHECKING

from .._swqos_data import SwqosRegion
from ._check import CheckedTransaction

if TYPE_CHECKING:
    from ._quic_watch import StreamWatch


class SwqosWarningKind(StrEnum):
    REGION_UNAVAILABLE = "region_unavailable"


@dataclass(frozen=True, slots=True)
class SwqosWarning:
    """Something worth knowing that did not stop the connection."""

    kind: SwqosWarningKind
    """What happened: a `nearest` candidate that could not be connected."""
    region: SwqosRegion
    """Region."""
    reason: str
    """Why (entry-supplied text, escaped and bounded)."""


@dataclass(frozen=True, slots=True)
class ConnectionInfo:
    """A connection's details."""

    region: SwqosRegion
    """Region."""
    address: str
    """Entry address, `host:port`."""
    handshake: float
    """Seconds from the first packet until the entry confirmed the handshake."""
    rtt: float
    """Round-trip estimate in seconds when the handshake completed."""
    server_identity: str | None
    """The public key of the certificate the entry presented, in base58, when readable.
    Reported for diagnostics only: the SDK does not compare it with any expected key,
    because the provider does not keep it stable."""
    open: bool
    """Whether the connection is still open."""


class SendReceipt:
    """What `Swqos.send` handed to QUIC."""

    __slots__ = ("_handed_off_at", "_region", "_transaction", "_watch")

    def __init__(
        self,
        transaction: CheckedTransaction,
        region: SwqosRegion,
        handed_off_at: datetime,
        watch: StreamWatch,
    ) -> None:
        self._transaction = transaction
        self._region = region
        self._handed_off_at = handed_off_at
        self._watch = watch

    @property
    def signature(self) -> str:
        """The first signature (the transaction id) in base58."""
        return self._transaction.signature

    @property
    def region(self) -> SwqosRegion:
        """The region the stream was written to."""
        return self._region

    @property
    def size(self) -> int:
        """Bytes written."""
        return self._transaction.size

    @property
    def handed_off_at(self) -> datetime:
        """When the bytes were handed to QUIC (UTC)."""
        return self._handed_off_at

    @property
    def transaction(self) -> CheckedTransaction:
        """What the pre-send check read."""
        return self._transaction

    async def acknowledged(self) -> None:
        """Waits until the QUIC stack of whoever answered the connection has acknowledged
        every byte.

        It does not show that the provider's entry received or forwarded the transaction,
        or that the transaction landed. This costs about one round trip plus the peer's
        ACK delay. Raises `SwqosSendError` when the connection is lost or the entry stops
        the stream first; wrap it in `asyncio.timeout` to bound the wait.
        """
        await asyncio.shield(self._watch.acknowledged)

    def __repr__(self) -> str:
        return (
            f"SendReceipt(signature={self.signature!r}, region={self._region!r}, "
            f"size={self.size}, handed_off_at={self._handed_off_at.isoformat()})"
        )
