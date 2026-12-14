"""Errors, one type per stage: configuration, check, connect, send, confirm.

Every error names the next thing to do (`next_step`), and none of them carries
the identity's secret key, or the file path or variable name an identity was
read from.
"""

from __future__ import annotations

from enum import StrEnum
from typing import TYPE_CHECKING

from .._swqos_data import SwqosRegion

if TYPE_CHECKING:
    from ..errors import ErpcError
    from ._check import TransactionFormat

# The most characters of entry-supplied text an error carries.
_PEER_TEXT_MAX_CHARS = 256


def peer_text(text: str) -> str:
    """Entry-supplied text as an error carries it.

    Every character outside printable ASCII (U+0020 to U+007E) is escaped and
    the text is cut to at most 256 characters, then `...`.
    """
    out: list[str] = []
    count = 0
    for character in text:
        if " " <= character <= "~":
            piece = character
        elif character in _SIMPLE_ESCAPES:
            piece = _SIMPLE_ESCAPES[character]
        else:
            piece = "\\u{" + format(ord(character), "x") + "}"
        if count + len(piece) > _PEER_TEXT_MAX_CHARS:
            out.append("...")
            break
        out.append(piece)
        count += len(piece)
    return "".join(out)


_SIMPLE_ESCAPES = {"\t": "\\t", "\r": "\\r", "\n": "\\n"}


def _show(value: object) -> str:
    return f"{value:g}s" if isinstance(value, float) else str(value)


def _require(kind: StrEnum, needed: tuple[str, ...], fields: dict[str, object]) -> None:
    missing = [name for name in needed if fields.get(name) is None]
    if missing:
        raise ValueError(f"{kind.value} needs {', '.join(missing)}")


class SwqosError(Exception):
    """Any SWQoS Premium error, by stage."""

    kind: StrEnum

    def __init__(self) -> None:
        super().__init__(f"{self._describe()}. {self.next_step()}{self._entry_detail()}")

    def _describe(self) -> str:
        raise NotImplementedError

    def _entry_detail(self) -> str:
        """What the entry said, when the message does not already carry it."""
        return ""

    def next_step(self) -> str:
        """One sentence on what to do next."""
        raise NotImplementedError


class ConfigErrorKind(StrEnum):
    IDENTITY_ENV_MISSING = "identity_env_missing"
    IDENTITY_FORMAT = "identity_format"
    IDENTITY_MISMATCH = "identity_mismatch"
    IDENTITY_FILE = "identity_file"
    MISSING_IDENTITY = "missing_identity"
    NO_REGIONS = "no_regions"
    DUPLICATE_REGION = "duplicate_region"
    INVALID_NEAREST = "invalid_nearest"
    INVALID_OPTION = "invalid_option"
    INVALID_ADDRESS = "invalid_address"
    QUIC_UNAVAILABLE = "quic_unavailable"
    TRANSPORT = "transport"


_CONFIG_NEEDS: dict[ConfigErrorKind, tuple[str, ...]] = {
    ConfigErrorKind.IDENTITY_FORMAT: ("origin", "problem"),
    ConfigErrorKind.IDENTITY_MISMATCH: ("origin",),
    ConfigErrorKind.IDENTITY_FILE: ("io_kind",),
    ConfigErrorKind.DUPLICATE_REGION: ("region",),
    ConfigErrorKind.INVALID_NEAREST: ("requested", "available"),
    ConfigErrorKind.INVALID_OPTION: ("option", "reason"),
    ConfigErrorKind.INVALID_ADDRESS: ("region", "address"),
    ConfigErrorKind.TRANSPORT: ("detail",),
}

_CONFIG_NEXT_STEPS: dict[ConfigErrorKind, str] = {
    ConfigErrorKind.IDENTITY_ENV_MISSING: (
        "Set the variable to the identity keypair JSON (64 numbers), "
        "or pass the identity with `identity`."
    ),
    ConfigErrorKind.IDENTITY_FORMAT: (
        "Provide the identity as a Solana keypair JSON array of 64 numbers "
        "(seed then public key)."
    ),
    ConfigErrorKind.IDENTITY_MISMATCH: (
        "Use the keypair file exactly as `solana-keygen` wrote it; "
        "the last 32 numbers must be the public key of the first 32."
    ),
    ConfigErrorKind.IDENTITY_FILE: "Check the path and its read permission.",
    ConfigErrorKind.MISSING_IDENTITY: (
        "Pass `identity`, `identity_file`, or `identity_env` to `Swqos.connect`."
    ),
    ConfigErrorKind.NO_REGIONS: (
        "Name regions with `regions` or let the SDK pick with `nearest`."
    ),
    ConfigErrorKind.DUPLICATE_REGION: "List each region once.",
    ConfigErrorKind.INVALID_NEAREST: (
        "Pass a count between 1 and the number of candidate regions."
    ),
    ConfigErrorKind.INVALID_OPTION: (
        "Pass the named option as `Swqos.connect` documents it; "
        "the message never repeats its value."
    ),
    ConfigErrorKind.INVALID_ADDRESS: "Pass the entry address with `endpoints`.",
    ConfigErrorKind.QUIC_UNAVAILABLE: (
        'Install the QUIC client with `pip install "erpc-sdk[swqos]>0.12.0"`.'
    ),
    ConfigErrorKind.TRANSPORT: "Report this as an SDK bug with the message.",
}


class SwqosConfigError(SwqosError):
    """The connect arguments or the identity configuration are invalid."""

    kind: ConfigErrorKind
    origin: str | None
    problem: str | None
    io_kind: str | None
    region: SwqosRegion | None
    requested: int | None
    available: int | None
    option: str | None
    reason: str | None
    address: str | None
    detail: str | None
    via: str | None
    path_like: bool

    def __init__(
        self,
        kind: ConfigErrorKind,
        *,
        origin: str | None = None,
        problem: str | None = None,
        io_kind: str | None = None,
        region: SwqosRegion | None = None,
        requested: int | None = None,
        available: int | None = None,
        option: str | None = None,
        reason: str | None = None,
        address: str | None = None,
        detail: str | None = None,
        via: str | None = None,
        path_like: bool = False,
    ) -> None:
        self.kind = kind
        self.origin = origin
        self.problem = problem
        self.io_kind = io_kind
        self.region = region
        self.requested = requested
        self.available = available
        self.option = option
        self.reason = reason
        self.address = address
        self.detail = detail
        self.via = via
        self.path_like = path_like
        _require(kind, _CONFIG_NEEDS.get(kind, ()), self.__dict__)
        super().__init__()

    def _describe(self) -> str:
        match self.kind:
            case ConfigErrorKind.IDENTITY_ENV_MISSING:
                return (
                    "the identity environment variable passed to "
                    f"{self.via or 'from_env'} is not set"
                )
            case ConfigErrorKind.IDENTITY_FORMAT:
                return f"the identity from {self.origin} is not a Solana keypair: {self.problem}"
            case ConfigErrorKind.IDENTITY_MISMATCH:
                return (
                    f"the identity from {self.origin} has a public key that does not match its seed"
                )
            case ConfigErrorKind.IDENTITY_FILE:
                return (
                    f"the identity file passed to {self.via or 'from_file'} "
                    f"could not be read ({self.io_kind})"
                )
            case ConfigErrorKind.MISSING_IDENTITY:
                return "no identity was configured"
            case ConfigErrorKind.NO_REGIONS:
                return "no region was selected"
            case ConfigErrorKind.DUPLICATE_REGION:
                return f"region {self.region} is listed more than once"
            case ConfigErrorKind.INVALID_NEAREST:
                return (
                    f"nearest({self.requested}) needs between 1 and "
                    f"{self.available} candidate regions"
                )
            case ConfigErrorKind.INVALID_OPTION:
                return f"the option {self.option} is invalid: {self.reason}"
            case ConfigErrorKind.INVALID_ADDRESS:
                return (
                    f"the address {self.address} for region {self.region} is not a socket address"
                )
            case ConfigErrorKind.QUIC_UNAVAILABLE:
                return "the QUIC client libraries are not installed"
            case ConfigErrorKind.TRANSPORT:
                return f"the QUIC client could not be configured: {self.detail}"

    def next_step(self) -> str:
        if self.kind is ConfigErrorKind.IDENTITY_FORMAT and self.path_like:
            # The variable held what looks like a path; neither the path nor the variable name
            # is repeated.
            reader = (
                "pass the path with `identity_file`"
                if self.via == "identity_env"
                else "read the file with `SwqosIdentity.from_file`"
            )
            return (
                "The variable holds a path, not the keypair JSON: "
                f"{reader}, or set the variable to the file's contents "
                'with `export NAME="$(cat <path>)"`.'
            )
        return _CONFIG_NEXT_STEPS[self.kind]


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
