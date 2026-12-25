"""Stable, credential-safe error types for the ERPC Python SDK."""

from __future__ import annotations

import re
from collections.abc import Iterable
from enum import StrEnum
from urllib.parse import quote, quote_plus

# A value of this length or more is redacted inside a longer word too. A shorter
# one is redacted only where it stands alone.
UNBOUNDED_VARIANT_LENGTH = 8


class ErpcErrorCode(StrEnum):
    """Stable machine-readable SDK error categories."""

    ABORTED = "ERPC_ABORTED"
    BATCH_POLICY = "ERPC_BATCH_POLICY"
    CONFIG = "ERPC_CONFIG"
    HTTP = "ERPC_HTTP"
    INVALID_RESPONSE = "ERPC_INVALID_RESPONSE"
    NOT_CONFIGURED = "ERPC_NOT_CONFIGURED"
    RPC = "ERPC_RPC"
    TIMEOUT = "ERPC_TIMEOUT"
    TRANSPORT = "ERPC_TRANSPORT"


def _reduce_error(error: BaseException) -> tuple[object, ...]:
    """Let `pickle` rebuild an error from its text and its fields.

    By default it passes the text to the class, which takes other arguments.
    """
    return type(error).__new__, (type(error), *error.args), error.__dict__


class ErpcError(Exception):
    """Base class for all SDK errors."""

    code: ErpcErrorCode

    def __init__(self, code: ErpcErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code

    __reduce__ = _reduce_error


class ErpcConfigError(ErpcError):
    """A setting or an argument is not valid. No request was sent."""

    def __init__(self, message: str) -> None:
        super().__init__(ErpcErrorCode.CONFIG, message)


class ErpcNotConfiguredError(ErpcError):
    """Raised when a requested chain or service has no configured transport."""

    namespace: str

    def __init__(self, namespace: str) -> None:
        self.namespace = namespace
        super().__init__(
            ErpcErrorCode.NOT_CONFIGURED,
            f"ERPC namespace {namespace!r} is not configured",
        )


class ErpcTransportError(ErpcError):
    """No answer arrived, or the program has closed the client.

    `reason` is "dns", "refused", "unreachable", "closed", "tls", or None when it
    is not known, or when the program has closed the client. After "dns" and "refused"
    the request was not sent. After "closed" the endpoint may have received it, and also
    when the program closed the client while the request waited for its answer.

    `http_status` is the HTTP status of an endpoint that refused a WebSocket, such as 401
    for a wrong key. It is None for every other error.

    `close_code` is the code with which the server closed a WebSocket, such as 1008 when it
    does not allow the connection any more. The text has the reason that came with it. It is
    None for every other error.
    """

    reason: str | None
    http_status: int | None = None
    close_code: int | None = None

    def __init__(self, message: str = "Unable to reach ERPC", *, reason: str | None = None) -> None:
        self.reason = reason
        super().__init__(ErpcErrorCode.TRANSPORT, message)


class ErpcHttpError(ErpcError):
    """The endpoint answered with a status that is not a success.

    `reason` is what the endpoint said, with credentials redacted. `retry_after`
    is how many seconds it asks to wait before another request.
    """

    status: int
    reason: str | None
    retry_after: float | None

    def __init__(
        self, status: int, *, reason: str | None = None, retry_after: float | None = None
    ) -> None:
        self.status = status
        self.reason = reason
        self.retry_after = retry_after
        message = f"ERPC request failed with HTTP {status}"
        super().__init__(ErpcErrorCode.HTTP, message if reason is None else f"{message}: {reason}")


class ErpcTimeoutError(ErpcError):
    timeout: float

    def __init__(self, timeout: float) -> None:
        self.timeout = timeout
        super().__init__(
            ErpcErrorCode.TIMEOUT,
            f"ERPC request timed out after {round(timeout * 1000)}ms",
        )


class ErpcAbortedError(ErpcError):
    def __init__(self) -> None:
        super().__init__(ErpcErrorCode.ABORTED, "ERPC request was aborted")


class ErpcInvalidResponseError(ErpcError):
    def __init__(self, message: str = "ERPC returned an invalid response") -> None:
        super().__init__(ErpcErrorCode.INVALID_RESPONSE, message)


class ErpcBatchPolicyError(ErpcError):
    def __init__(self, message: str) -> None:
        super().__init__(ErpcErrorCode.BATCH_POLICY, message)


class ErpcJsonRpcError(ErpcError):
    """A JSON-RPC error with credential-redacted message and data."""

    rpc_code: int
    data: object | None

    def __init__(self, rpc_code: int, message: str, data: object | None = None) -> None:
        self.rpc_code = rpc_code
        self.data = data
        super().__init__(ErpcErrorCode.RPC, message)


def _credential_values(credential: str | Iterable[str]) -> tuple[str, ...]:
    if isinstance(credential, str):
        return (credential,)
    return tuple(value for value in credential if isinstance(value, str))


def credential_variants(credential: str | Iterable[str]) -> tuple[str, ...]:
    values: set[str] = set()
    for value in _credential_values(credential):
        if not value:
            continue
        component_encoded = quote(value, safe="~()*!.'")
        query_encoded = quote_plus(value)
        values.update({value, component_encoded, query_encoded})
    return tuple(sorted((value for value in values if value), key=len, reverse=True))


def _variant_pattern(value: str, whole_words: bool) -> str:
    """Match one variant, folding only the hex digits in percent escapes.

    With ``whole_words``, a value under eight characters must stand alone: a
    chain ID in a path, for example, also occurs inside revert data.
    """
    parts: list[str] = []
    index = 0
    while index < len(value):
        if (
            value[index] == "%"
            and index + 2 < len(value)
            and value[index + 1] in "0123456789abcdefABCDEF"
            and value[index + 2] in "0123456789abcdefABCDEF"
        ):
            first = value[index + 1]
            second = value[index + 2]
            first_class = first if first.isdigit() else f"{first.lower()}{first.upper()}"
            second_class = second if second.isdigit() else f"{second.lower()}{second.upper()}"
            parts.append(f"%[{first_class}][{second_class}]")
            index += 3
            continue
        parts.append(re.escape(value[index]))
        index += 1
    pattern = "".join(parts)
    return (
        rf"(?<!\w){pattern}(?!\w)"
        if whole_words and len(value) < UNBOUNDED_VARIANT_LENGTH
        else pattern
    )


def redact_text(value: str, credential: str | Iterable[str]) -> str:
    # Materialize iterable credentials once.  Direct endpoint redaction is
    # applied independently to the message, data keys, and data values.
    # Escaped text such as `%3Dvalue` hides where a word starts.
    whole_words = re.search(r"[%\\]", value) is None
    # URL encoders differ in the case of hexadecimal digits after `%`. Match
    # that case variation while keeping ordinary credential characters exact.
    for variant in credential_variants(_credential_values(credential)):
        pattern = _variant_pattern(variant, whole_words)
        value = re.sub(pattern, "[REDACTED]", value, flags=re.ASCII)
    return value


def redact_value(value: object, credential: str | Iterable[str], depth: int = 0) -> object:
    credentials = _credential_values(credential) if depth == 0 else credential
    if depth >= 32:
        return "[REDACTED]"
    if isinstance(value, str):
        return redact_text(value, credentials)
    if isinstance(value, list):
        return [redact_value(item, credentials, depth + 1) for item in value]
    if isinstance(value, tuple):
        return tuple(redact_value(item, credentials, depth + 1) for item in value)
    if isinstance(value, dict):
        return {
            redact_text(key, credentials) if isinstance(key, str) else key: redact_value(
                item, credentials, depth + 1
            )
            for key, item in value.items()
        }
    return value
