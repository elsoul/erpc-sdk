"""A landing that cannot be read."""

from __future__ import annotations

from enum import StrEnum
from typing import TYPE_CHECKING

from ._base import SwqosError, _require

if TYPE_CHECKING:
    from ...errors import ErpcError


class ConfirmErrorKind(StrEnum):
    RPC = "rpc"
    UNEXPECTED_RESPONSE = "unexpected_response"


_CONFIRM_NEEDS: dict[ConfirmErrorKind, tuple[str, ...]] = {
    ConfirmErrorKind.RPC: ("cause",),
    ConfirmErrorKind.UNEXPECTED_RESPONSE: ("method",),
}

_CONFIRM_NEXT_STEPS: dict[ConfirmErrorKind, str] = {
    ConfirmErrorKind.RPC: "Check the RPC endpoint and API key, then read the status again.",
    ConfirmErrorKind.UNEXPECTED_RESPONSE: "Check that the endpoint is a Solana JSON-RPC endpoint.",
}


class SwqosConfirmError(SwqosError):
    """The landing status could not be read.

    `cause` is the RPC client's error for kind `rpc`; `method` is the RPC method whose
    answer had an unexpected shape for kind `unexpected_response`.
    """

    kind: ConfirmErrorKind
    cause: ErpcError | None
    method: str | None

    def __init__(
        self,
        kind: ConfirmErrorKind,
        *,
        cause: ErpcError | None = None,
        method: str | None = None,
    ) -> None:
        self.kind = kind
        self.cause = cause
        self.method = method
        _require(kind, _CONFIRM_NEEDS[kind], self.__dict__)
        super().__init__()

    def _describe(self) -> str:
        match self.kind:
            case ConfirmErrorKind.RPC:
                return f"the landing status could not be read: {self.cause}"
            case ConfirmErrorKind.UNEXPECTED_RESPONSE:
                return f"the RPC returned an unexpected {self.method} result"

    def next_step(self) -> str:
        return _CONFIRM_NEXT_STEPS[self.kind]
