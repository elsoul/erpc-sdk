"""One persistent WebSocket connection, and the JSON-RPC calls over it."""

from __future__ import annotations

import asyncio
import inspect
import itertools
import json
from collections.abc import Awaitable, Callable, Iterable
from contextlib import suppress
from typing import Any, cast

from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import WebSocketException

from ._http_request import _run_with_deadline
from ._log_privacy import WEBSOCKET_LOGGER
from .config import hosted_redactions
from .errors import (
    ErpcAbortedError,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    ErpcNotConfiguredError,
    ErpcTimeoutError,
    ErpcTransportError,
    redact_text,
    redact_value,
)
from .transport import strip_url_query
from .types import DEFAULT_REQUEST_OPTIONS, JsonRpcId, JsonRpcParams, JsonValue, RequestOptions

Notification = dict[str, JsonValue]
NotificationListener = Callable[[Notification], object]
# Called with whether the connection was lost, and not closed by the caller.
EndListener = Callable[[bool], object]


class _DirectConnect(connect):
    """Connects to the given host only.

    The base class follows a handshake redirect, which would hand the caller's
    subscriptions and transactions to a host they never configured.
    """

    def __init__(self, uri: str, **options: Any) -> None:
        super().__init__(uri, logger=WEBSOCKET_LOGGER, **options)

    def process_redirect(self, exc: Exception) -> Exception | str:
        return exc


def _notify(listener: NotificationListener, notification: Notification) -> None:
    # A listener cannot interrupt notification routing.
    with suppress(Exception):
        result = listener(notification)
        if inspect.isawaitable(result):
            asyncio.ensure_future(cast(Awaitable[object], result))


class WebSocketJsonRpcTransport:
    """Lazy persistent WebSocket transport; the credential URL is never exposed."""

    # On the class, because a subclass of yours may not call ``super().__init__``.
    _end_listeners: frozenset[EndListener] = frozenset()

    def __init__(
        self,
        connection_url: str,
        credential: str,
        timeout: float,
        *,
        direct: bool = False,
        redactions: Iterable[str] = (),
    ) -> None:
        self._connection_url = connection_url
        self._credential = credential
        self._timeout = timeout
        self._direct = direct
        self._redactions = tuple(redactions) or hosted_redactions(credential, {}, connection_url)
        self._ids = itertools.count(1)
        self._connection: ClientConnection | None = None
        self._connect_lock = asyncio.Lock()
        self._reader_task: asyncio.Task[None] | None = None
        self._pending: dict[JsonRpcId, asyncio.Future[object]] = {}
        self._listeners: set[NotificationListener] = set()
        self._closed = False

    @property
    def endpoint(self) -> str:
        """Return a diagnostic-safe endpoint without direct query values."""
        return strip_url_query(self._connection_url)

    async def _ensure_connection(self) -> ClientConnection:
        if self._closed:
            raise ErpcTransportError("WebSocket transport is closed")
        if self._connection is not None:
            return self._connection
        async with self._connect_lock:
            if self._connection is not None:
                return self._connection
            connection_error: ErpcTransportError | ErpcTimeoutError | None = None
            try:
                async with asyncio.timeout(self._timeout):
                    connection = await _DirectConnect(
                        self._connection_url, open_timeout=self._timeout
                    )
            except TimeoutError:
                connection_error = ErpcTimeoutError(self._timeout)
            except (OSError, WebSocketException):
                connection_error = ErpcTransportError("Unable to reach ERPC WebSocket")
            if connection_error is not None:
                raise connection_error
            self._connection = connection
            self._reader_task = asyncio.create_task(self._read(connection))
            return connection

    async def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        connection = await self._ensure_connection()
        request_id = next(self._ids)
        body: dict[str, object] = {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": method,
        }
        if params is not None:
            body["params"] = params
        future: asyncio.Future[object] = asyncio.get_running_loop().create_future()
        self._pending[request_id] = future
        request_error: ErpcTransportError | None = None
        try:
            try:
                await _run_with_deadline(
                    connection.send(json.dumps(body)), self._timeout, options
                )
                response = await _run_with_deadline(future, self._timeout, options)
            except (ErpcAbortedError, ErpcTimeoutError):
                raise
            except (OSError, WebSocketException):
                request_error = ErpcTransportError("Unable to reach ERPC WebSocket")
        finally:
            self._pending.pop(request_id, None)
        if request_error is not None:
            raise request_error
        if not isinstance(response, dict) or response.get("id") != request_id:
            raise ErpcInvalidResponseError("ERPC returned an invalid WebSocket response")
        if "error" in response:
            rpc_error = response["error"]
            if not isinstance(rpc_error, dict):
                raise ErpcInvalidResponseError("ERPC returned an invalid RPC error")
            code = rpc_error.get("code")
            message = rpc_error.get("message")
            if not isinstance(code, int) or isinstance(code, bool) or not isinstance(message, str):
                raise ErpcInvalidResponseError("ERPC returned an invalid RPC error")
            data = rpc_error.get("data")
            raise ErpcJsonRpcError(
                code,
                redact_text(message, self._redactions),
                redact_value(data, self._redactions) if data is not None else None,
            )
        if "result" not in response:
            raise ErpcInvalidResponseError("ERPC returned an invalid WebSocket response")
        return cast(JsonValue, response["result"])

    async def _read(self, connection: ClientConnection) -> None:
        error: ErpcTransportError | None = ErpcTransportError("ERPC WebSocket connection closed")
        try:
            async for raw in connection:
                try:
                    value = json.loads(raw)
                except (TypeError, ValueError):
                    continue
                if not isinstance(value, dict):
                    continue
                request_id = value.get("id")
                if isinstance(request_id, (int, str)) and not isinstance(request_id, bool):
                    pending = self._pending.get(request_id)
                    if pending is not None and not pending.done():
                        pending.set_result(value)
                elif isinstance(value.get("method"), str) and "params" in value:
                    notification = cast(Notification, value)
                    for listener in tuple(self._listeners):
                        _notify(listener, notification)
        except asyncio.CancelledError:
            error = None
            raise
        except (OSError, WebSocketException):
            pass
        finally:
            if self._connection is connection:
                self._connection = None
            if error is not None:
                for pending in tuple(self._pending.values()):
                    if not pending.done():
                        pending.set_exception(error)
                self._end_subscriptions(lost=not self._closed)

    def _end_subscriptions(self, *, lost: bool) -> None:
        ended, self._end_listeners = self._end_listeners, frozenset()
        for listener in ended:
            listener(lost)

    def on_notification(self, listener: NotificationListener) -> Callable[[], None]:
        self._listeners.add(listener)

        def remove() -> None:
            self._listeners.discard(listener)

        return remove

    def on_end(self, listener: EndListener) -> Callable[[], None]:
        """Call the listener once when the connection ends."""
        self._end_listeners |= {listener}

        def remove() -> None:
            self._end_listeners -= {listener}

        return remove

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        connection, self._connection = self._connection, None
        reader, self._reader_task = self._reader_task, None
        if connection is not None:
            with suppress(Exception):
                await connection.close()
        if reader is not None:
            reader.cancel()
            await asyncio.gather(reader, return_exceptions=True)
        error = ErpcTransportError("WebSocket transport is closed")
        for pending in tuple(self._pending.values()):
            if not pending.done():
                pending.set_exception(error)
        self._pending.clear()
        self._end_subscriptions(lost=False)
        self._listeners.clear()


class UnavailableWebSocketJsonRpcTransport(WebSocketJsonRpcTransport):
    """A local transport target for an unconfigured subscription namespace."""

    def __init__(self, namespace: str) -> None:
        self._namespace = namespace
        self._listeners: set[NotificationListener] = set()

    @property
    def endpoint(self) -> str:
        return ""

    async def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> JsonValue:
        del method, params, options
        raise ErpcNotConfiguredError(self._namespace)

    async def close(self) -> None:
        self._listeners.clear()
