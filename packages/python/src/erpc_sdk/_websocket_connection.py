"""Opens the connection of a subscription. Only this module loads the `websockets` library."""

from __future__ import annotations

import socket
from typing import Any

from websockets.asyncio.client import connect
from websockets.exceptions import InvalidStatus, WebSocketException

from ._failure import transport_error, with_key_advice
from ._log_privacy import WEBSOCKET_LOGGER
from .errors import ErpcTransportError

CONNECTION_ERRORS = (OSError, WebSocketException)
# Before 14.2, `connect` does not wrap what goes wrong while it reads the answer of the server.
# In every version, a host name with a mistake is a ValueError.
CONNECT_ERRORS = (
    *CONNECTION_ERRORS,
    AssertionError,
    EOFError,
    LookupError,
    NotImplementedError,
    ValueError,
)


def _connect_error(error: Exception, *, rpc_key: bool) -> ErpcTransportError:
    """Say why there is no connection, without the URL or the text that came with a refusal."""
    message = "Unable to reach ERPC WebSocket"
    if isinstance(error, UnicodeError):
        # The name is encoded before it is looked up, and one like "a..example" fails there.
        error = socket.gaierror()
    if not isinstance(error, InvalidStatus):
        return transport_error(error, message)
    status = error.response.status_code
    message = f"{message}: HTTP {status}"
    refusal = ErpcTransportError(with_key_advice(message, status) if rpc_key else message)
    refusal.http_status = status
    return refusal


class _DirectConnect(connect):
    """Connects to the given host only.

    The base class follows a handshake redirect, which would hand the caller's
    subscriptions and transactions to a host they never configured.
    """

    def __init__(self, uri: str, **options: Any) -> None:
        # Without `max_size`, a message over 1 MiB would end the connection.
        super().__init__(uri, logger=WEBSOCKET_LOGGER, max_size=None, **options)

    def process_redirect(self, exc: Exception) -> Exception | str:
        return exc
