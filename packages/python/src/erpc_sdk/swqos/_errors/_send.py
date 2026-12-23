"""A send that did not finish."""

from __future__ import annotations

from enum import StrEnum

from ..._swqos_data import SwqosRegion
from ._base import SwqosError, _require, _show


class SendErrorKind(StrEnum):
    CONNECTION_LOST = "connection_lost"
    STREAM_STOPPED = "stream_stopped"
    TIMEOUT = "timeout"


_SEND_NEEDS: dict[SendErrorKind, tuple[str, ...]] = {
    SendErrorKind.CONNECTION_LOST: ("region", "handed_off", "detail"),
    SendErrorKind.STREAM_STOPPED: ("region", "code"),
    SendErrorKind.TIMEOUT: ("region", "after"),
}


class SwqosSendError(SwqosError):
    """The transaction could not be handed to QUIC, or the peer refused it.

    `handed_off` tells whether every byte had been handed to QUIC before the
    connection was lost. `after` is seconds.
    """

    kind: SendErrorKind
    region: SwqosRegion | None
    handed_off: bool | None
    detail: str | None
    code: int | None
    after: float | None

    def __init__(
        self,
        kind: SendErrorKind,
        *,
        region: SwqosRegion | None = None,
        handed_off: bool | None = None,
        detail: str | None = None,
        code: int | None = None,
        after: float | None = None,
    ) -> None:
        self.kind = kind
        self.region = region
        self.handed_off = handed_off
        self.detail = detail
        self.code = code
        self.after = None if after is None else float(after)
        _require(kind, _SEND_NEEDS.get(kind, ()), self.__dict__)
        super().__init__()

    def _describe(self) -> str:
        match self.kind:
            case SendErrorKind.CONNECTION_LOST:
                return f"the connection to region {self.region} was lost ({self.detail})"
            case SendErrorKind.STREAM_STOPPED:
                return f"region {self.region} stopped the stream with code {self.code}"
            case SendErrorKind.TIMEOUT:
                return f"region {self.region} had no free stream within {_show(self.after)}"

    def next_step(self) -> str:
        if self.kind is SendErrorKind.STREAM_STOPPED or (
            self.kind is SendErrorKind.CONNECTION_LOST and self.handed_off
        ):
            return "The bytes may have arrived; read the landing status before sending them again."
        return (
            "Nothing was handed off; sending the same bytes again is safe "
            "(the signature lands at most once)."
        )
