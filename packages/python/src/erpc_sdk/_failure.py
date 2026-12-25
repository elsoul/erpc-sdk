"""What an error says about a request that failed."""

from __future__ import annotations

import asyncio
import errno
import json
import math
import re
import socket
import ssl
from collections.abc import Iterable, Iterator
from typing import TYPE_CHECKING

import httpx

from ._log_privacy import HTTP_LIBRARY_ERRORS
from .errors import ErpcHttpError, ErpcTransportError, redact_text

if TYPE_CHECKING:
    from websockets.frames import Close

BODY_LIMIT = 65_536
BODY_WAIT_SECONDS = 1.0
REASON_LIMIT = 300
# They say how a connection has ended. A server cannot send them.
NEVER_SENT = (1005, 1006, 1015)


async def _read_body(response: httpx.Response, deadline: float) -> bytes:
    """The status is known, so the text that explains it is read only for a moment.

    The moment ends before the request times out, so that the status is kept.
    """
    body = b""
    left = deadline - asyncio.get_running_loop().time()
    async with asyncio.timeout(min(BODY_WAIT_SECONDS, left / 2)):
        async for chunk in response.aiter_bytes():
            body += chunk
            if len(body) > BODY_LIMIT:
                return b""
    return body


def _reason_in(body: bytes) -> str | None:
    """Read `{message}`, `{error: text}`, and `{error: {message}}`."""
    answer = json.loads(body)
    if not isinstance(answer, dict):
        return None
    error = answer.get("error")
    nested = error.get("message") if isinstance(error, dict) else error
    return next(
        (value for value in (nested, answer.get("message")) if isinstance(value, str)), None
    )


def _clean(text: str, redactions: Iterable[str]) -> str:
    """What the server says, in one line and without credentials."""
    text = re.sub("^\u26a0\ufe0f?", "", redact_text(text, redactions))
    return re.sub(r"[\s\x00-\x1f\x7f-\x9f]+", " ", text).strip()[:REASON_LIMIT]


def with_key_advice(text: str, status: int) -> str:
    """Only for a request that had an RPC key: a node of your own and the REST API have others."""
    return f"{text.rstrip('.')}; check the RPC key" if status == 401 else text


async def http_error(
    response: httpx.Response,
    redactions: Iterable[str],
    deadline: float = math.inf,
    *,
    rpc_key: bool,
) -> ErpcHttpError:
    """Describe an answer whose status is not a success."""
    reason = ""
    try:
        reason = _clean(_reason_in(await _read_body(response, deadline)) or "", redactions)
    except (*HTTP_LIBRARY_ERRORS, httpx.StreamError, TimeoutError, RecursionError):
        pass
    retry_after = response.headers.get("retry-after", "")
    error = ErpcHttpError(
        response.status_code,
        reason=reason or None,
        retry_after=float(retry_after) if re.fullmatch("[0-9]{1,9}", retry_after) else None,
    )
    if rpc_key:
        error.args = (with_key_advice(str(error), error.status),)
    return error


def _causes(error: BaseException | None, depth: int = 0) -> Iterator[BaseException]:
    if error is None or depth > 8:
        return
    yield error
    # A context that is not suppressed can be the error that the caller is
    # handling, which says nothing about this request.
    context = error.__context__ if error.__suppress_context__ else None
    yield from _causes(error.__cause__ or context, depth + 1)
    if isinstance(error, BaseExceptionGroup):
        for item in error.exceptions:
            yield from _causes(item, depth + 1)
    if isinstance(error, OSError) and error.errno is None:
        # For a host with several addresses, asyncio puts their errors into one text.
        for number in re.findall(r"\[Errno (\d+)\]", str(error)):
            yield OSError(int(number), "")


def _transport_reason(error: BaseException) -> tuple[str, str] | None:
    if isinstance(error, socket.gaierror):
        return "dns", "the host name was not found"
    if isinstance(error, ssl.SSLError) and not isinstance(error, ssl.SSLEOFError):
        return "tls", "the TLS connection failed"
    if isinstance(error, ConnectionRefusedError):
        return "refused", "the connection was refused"
    if isinstance(error, OSError) and error.errno in (errno.ENETUNREACH, errno.EHOSTUNREACH):
        return "unreachable", "the network is unreachable"
    closed = isinstance(error, httpx.RemoteProtocolError) and re.search(
        "disconnected|closed connection", str(error)
    )
    if closed or isinstance(error, ConnectionError | EOFError | ssl.SSLEOFError):
        return "closed", "the connection was closed before the answer was complete"
    return None


def transport_error(
    error: BaseException, message: str = "Unable to reach ERPC"
) -> ErpcTransportError:
    """Keep only the reason: the library's error may name the request URL or a header."""
    known = next(filter(None, map(_transport_reason, _causes(error))), None)
    if known is None:
        return ErpcTransportError(message)
    return ErpcTransportError(f"{message}: {known[1]}", reason=known[0])


def connection_closed(
    frame: Close | None = None, redactions: Iterable[str] = ()
) -> ErpcTransportError:
    """The error of all that ends with a WebSocket. The server says why in its last frame."""
    message = "ERPC WebSocket connection closed"
    if frame is None or frame.code in NEVER_SENT:
        return ErpcTransportError(message)
    reason = _clean(frame.reason, redactions)
    message = f"{message} with code {frame.code}"
    error = ErpcTransportError(f"{message}: {reason}" if reason else message)
    error.close_code = frame.code
    return error
