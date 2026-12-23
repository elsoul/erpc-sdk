"""Keeps credentials out of what the HTTP and WebSocket libraries log and raise.

The libraries log request URLs and headers through their own loggers. Only the
records of the SDK's own requests are changed; the caller's other use of the
same libraries logs as before.
"""

from __future__ import annotations

import logging
import ssl
from collections.abc import Callable, Coroutine
from contextvars import ContextVar
from functools import wraps
from typing import Any, ParamSpec, TypeVar

import httpx

_Params = ParamSpec("_Params")
_Result = TypeVar("_Result")

_HTTP_LOGGERS = (
    "httpx",
    "httpcore.connection",
    "httpcore.http11",
    "httpcore.http2",
    "httpcore.proxy",
    "httpcore.socks",
    # Header compression, used when the caller's client speaks HTTP/2.
    "hpack.hpack",
    "hpack.table",
)

# What the HTTP library raises for a request it cannot build or send. The text or
# the attributes may hold a header or the URL, so an SDK error replaces it.
# An older httpcore lets the error of a failed TLS handshake through.
HTTP_LIBRARY_ERRORS = (httpx.HTTPError, httpx.InvalidURL, ValueError, ssl.SSLError)

_sending: ContextVar[bool] = ContextVar("erpc_sdk_sending", default=False)


def _origin(value: object) -> object:
    if isinstance(value, httpx.URL):
        return value.copy_with(userinfo=b"", raw_path=b"/", fragment=None)
    return value


class _SdkRequestFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if not _sending.get():
            return True
        if record.name == "httpx":
            if isinstance(record.args, tuple):
                # Method, URL, version and status. The server writes the reason after them.
                shown = tuple(_origin(value) for value in record.args[:4])
                record.args = shown + ("",) * (len(record.args) - len(shown))
        else:
            # The event name; what follows it are headers and exceptions.
            record.msg = str(record.msg).split(" ", 1)[0]
            record.args = ()
        return True


_FILTER = _SdkRequestFilter()


def private_logs(
    send: Callable[_Params, Coroutine[Any, Any, _Result]],
) -> Callable[_Params, Coroutine[Any, Any, _Result]]:
    """Decorate a function that sends one SDK request and reads its answer."""

    @wraps(send)
    async def wrapped(*args: _Params.args, **kwargs: _Params.kwargs) -> _Result:
        for name in _HTTP_LOGGERS:
            logging.getLogger(name).addFilter(_FILTER)
        token = _sending.set(True)
        try:
            return await send(*args, **kwargs)
        finally:
            _sending.reset(token)

    return wrapped


def _above_debug(record: logging.LogRecord) -> bool:
    return record.levelno > logging.DEBUG


# A WebSocket logs its handshake, headers and messages at DEBUG.
WEBSOCKET_LOGGER = logging.getLogger("erpc_sdk.websocket")
WEBSOCKET_LOGGER.addFilter(_above_debug)
