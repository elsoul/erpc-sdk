"""Opens the connection of a subscription. Only this module loads the `websockets` library."""

from __future__ import annotations

from typing import Any

from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException

from ._log_privacy import WEBSOCKET_LOGGER

CONNECTION_ERRORS = (OSError, WebSocketException)


class _DirectConnect(connect):
    """Connects to the given host only.

    The base class follows a handshake redirect, which would hand the caller's
    subscriptions and transactions to a host they never configured.
    """

    def __init__(self, uri: str, **options: Any) -> None:
        super().__init__(uri, logger=WEBSOCKET_LOGGER, **options)

    def process_redirect(self, exc: Exception) -> Exception | str:
        return exc
