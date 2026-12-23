"""An entry that cannot be connected."""

from __future__ import annotations

from enum import StrEnum

from ..._swqos_data import SwqosRegion
from ._base import SwqosError, _require, _show, peer_text


class ConnectErrorKind(StrEnum):
    NOT_ALLOWLISTED = "not_allowlisted"
    REJECTED = "rejected"
    ALPN_MISMATCH = "alpn_mismatch"
    TIMEOUT = "timeout"
    UNREACHABLE = "unreachable"
    CONNECT_BUDGET_EXHAUSTED = "connect_budget_exhausted"
    SERVER_AUTHENTICATION_FAILED = "server_authentication_failed"
    REOPEN_CANCELLED = "reopen_cancelled"


_CONNECT_NEEDS: dict[ConnectErrorKind, tuple[str, ...]] = {
    ConnectErrorKind.NOT_ALLOWLISTED: ("region", "identity", "reason"),
    ConnectErrorKind.REJECTED: ("region", "code", "reason"),
    ConnectErrorKind.ALPN_MISMATCH: ("region",),
    ConnectErrorKind.TIMEOUT: ("region", "after"),
    ConnectErrorKind.UNREACHABLE: ("region", "detail"),
    ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED: ("retry_after",),
    ConnectErrorKind.SERVER_AUTHENTICATION_FAILED: ("region", "reason"),
    ConnectErrorKind.REOPEN_CANCELLED: ("region",),
}

_CONNECT_NEXT_STEPS: dict[ConnectErrorKind, str] = {
    ConnectErrorKind.NOT_ALLOWLISTED: (
        "Register this identity's public key for the region at "
        "https://dashboard.erpc.global/en/user/swqos; "
        "registration takes about 30 seconds to reach the entries."
    ),
    ConnectErrorKind.REJECTED: (
        "Read the reason; if it persists, try another region and report the code."
    ),
    ConnectErrorKind.ALPN_MISMATCH: (
        "Check that the address is an SWQoS Premium QUIC entry, not another service."
    ),
    ConnectErrorKind.TIMEOUT: (
        "Check UDP egress to the entry, then try again or pick another region."
    ),
    ConnectErrorKind.UNREACHABLE: (
        "Check UDP egress to the entry, then try again or pick another region."
    ),
    ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED: (
        "Wait for `retry_after`; other processes using the same identity count against "
        "the same limit."
    ),
    ConnectErrorKind.SERVER_AUTHENTICATION_FAILED: (
        "Do not send through this address: whoever answered could not prove it holds "
        "the key it presented. Check the address and the network path."
    ),
    ConnectErrorKind.REOPEN_CANCELLED: (
        "Let a send run for at least the connect timeout; the region is tried again "
        "one second after the dropped re-open."
    ),
}


class SwqosConnectError(SwqosError):
    """No connection could be established or kept.

    `reason` is entry-supplied text and is escaped and bounded by `peer_text`.
    `after` and `retry_after` are seconds.
    """

    kind: ConnectErrorKind
    region: SwqosRegion | None
    identity: str | None
    reason: str | None
    code: int | None
    after: float | None
    detail: str | None
    retry_after: float | None

    def __init__(
        self,
        kind: ConnectErrorKind,
        *,
        region: SwqosRegion | None = None,
        identity: str | None = None,
        reason: str | None = None,
        code: int | None = None,
        after: float | None = None,
        detail: str | None = None,
        retry_after: float | None = None,
    ) -> None:
        self.kind = kind
        self.region = region
        self.identity = identity
        self.reason = None if reason is None else peer_text(reason)
        self.code = code
        self.after = None if after is None else float(after)
        self.detail = detail
        self.retry_after = None if retry_after is None else float(retry_after)
        _require(kind, _CONNECT_NEEDS.get(kind, ()), self.__dict__)
        super().__init__()

    def _describe(self) -> str:
        match self.kind:
            case ConnectErrorKind.NOT_ALLOWLISTED:
                return (
                    f"region {self.region} rejected identity {self.identity}: this public "
                    "key is not registered for SWQoS Premium in that region"
                )
            case ConnectErrorKind.REJECTED:
                return (
                    f"region {self.region} closed the connection "
                    f"(code {self.code:#x}): {self.reason}"
                )
            case ConnectErrorKind.ALPN_MISMATCH:
                return f"region {self.region} does not accept the application protocol"
            case ConnectErrorKind.TIMEOUT:
                return (
                    f"region {self.region} did not confirm the handshake "
                    f"within {_show(self.after)}"
                )
            case ConnectErrorKind.UNREACHABLE:
                return f"region {self.region} could not be reached: {self.detail}"
            case ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED:
                return (
                    "the connection budget for this identity is used up; "
                    f"retry after {_show(self.retry_after)}"
                )
            case ConnectErrorKind.SERVER_AUTHENTICATION_FAILED:
                return f"region {self.region} failed this client's TLS checks: {self.reason}"
            case ConnectErrorKind.REOPEN_CANCELLED:
                return (
                    f"the re-open of region {self.region} was dropped "
                    "before its handshake finished"
                )

    def next_step(self) -> str:
        return _CONNECT_NEXT_STEPS[self.kind]

    def _entry_detail(self) -> str:
        # Same order as the Rust message: the SDK's sentence, the next step, then the
        # entry's own text, so a reader meets what to do before what the entry said.
        if self.kind is ConnectErrorKind.NOT_ALLOWLISTED:
            return f" Detail from the entry: {self.reason}"
        return ""

    def message_with_detail(self) -> str:
        """The SDK's sentence without the next step, then the entry's own text when it gave
        any (`not_allowlisted`): the form Rust's `message_with_detail` gives."""
        sentence = self._describe()
        if self.kind is ConnectErrorKind.NOT_ALLOWLISTED:
            return f"{sentence}.{self._entry_detail()}"
        return sentence
