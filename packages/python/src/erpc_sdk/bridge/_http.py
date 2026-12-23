"""One HTTP call: its cancellation, timeout, and bounded body."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping
from contextlib import suppress
from typing import Any

import httpx

from .._log_privacy import private_logs
from ..types import RequestOptions
from ._errors import BridgeError, BridgeErrorCode, _fail
from ._request import MAX_RESPONSE_BYTES


def _request_options(value: object) -> RequestOptions:
    if isinstance(value, RequestOptions):
        return value
    # Accept a small mapping convenience while keeping the package's normal
    # RequestOptions type as the documented API.
    if isinstance(value, Mapping) and set(value).issubset({"cancel_event"}):
        event = value.get("cancel_event")
        if event is None or isinstance(event, asyncio.Event):
            return RequestOptions(cancel_event=event)
    _fail(BridgeErrorCode.INVALID_ARGUMENT)


async def _cancel_task(task: asyncio.Task[Any]) -> None:
    if not task.done():
        task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def _await_provider(
    task: asyncio.Task[str],
    timeout: float,
    options: RequestOptions,
) -> str:
    cancel_event = options.cancel_event
    if cancel_event is not None and cancel_event.is_set():
        await _cancel_task(task)
        _fail(BridgeErrorCode.ABORTED)
    cancel_task: asyncio.Task[bool] | None = None
    try:
        if cancel_event is None:
            timed_out = False
            try:
                return await asyncio.wait_for(task, timeout)
            except TimeoutError:
                await _cancel_task(task)
                timed_out = True
            if timed_out:
                _fail(BridgeErrorCode.TIMEOUT)
        assert cancel_event is not None
        cancel_task = asyncio.create_task(cancel_event.wait())
        done, _ = await asyncio.wait(
            {task, cancel_task}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED
        )
        if not done:
            await _cancel_task(task)
            _fail(BridgeErrorCode.TIMEOUT)
        if cancel_task in done:
            await _cancel_task(task)
            _fail(BridgeErrorCode.ABORTED)
        return await task
    except asyncio.CancelledError:
        await _cancel_task(task)
        raise
    finally:
        if cancel_task is not None and not cancel_task.done():
            cancel_task.cancel()
        if cancel_task is not None:
            await asyncio.gather(cancel_task, return_exceptions=True)


async def _read_body(
    response: httpx.Response, transport: BridgeErrorCode, invalid: BridgeErrorCode
) -> str:
    chunks = bytearray()
    read_failed = False
    try:
        async for chunk in response.aiter_bytes():
            if len(chunks) + len(chunk) > MAX_RESPONSE_BYTES:
                _fail(invalid)
            chunks.extend(chunk)
    except BridgeError:
        raise
    except Exception:
        read_failed = True
    if read_failed:
        _fail(transport)
    with suppress(UnicodeDecodeError):
        return bytes(chunks).decode("utf-8", errors="strict")
    _fail(invalid)


def _build_request(
    method: str, url: str, headers: Mapping[str, str], body: str | None = None
) -> httpx.Request | None:
    """Build a request, or return None: the library's error can quote the URL or a header."""
    with suppress(TypeError, UnicodeError, ValueError, httpx.InvalidURL):
        content = None if body is None else body.encode("utf-8")
        return httpx.Request(method, url, headers=headers, content=content)
    return None


async def _exchange(
    client: httpx.AsyncClient,
    request: httpx.Request,
    timeout: float,
    options: RequestOptions,
    check_status: Callable[[int], None],
    *,
    transport: BridgeErrorCode = BridgeErrorCode.PROVIDER_TRANSPORT,
    invalid: BridgeErrorCode = BridgeErrorCode.PROVIDER_INVALID_RESPONSE,
) -> str:
    """Send one request once, without following a redirect, and return the answer's text.

    ``check_status`` refuses a status. Every other failure of the connection is ``transport``,
    and an answer that is too large or not UTF-8 is ``invalid``.
    """

    @private_logs
    async def send_and_read() -> str:
        response: httpx.Response | None = None
        try:
            response = await client.send(request, auth=None, follow_redirects=False, stream=True)
            check_status(response.status_code)
            return await _read_body(response, transport, invalid)
        finally:
            if response is not None:
                with suppress(Exception):
                    await response.aclose()

    code = transport
    status: int | None = None
    try:
        return await _await_provider(asyncio.create_task(send_and_read()), timeout, options)
    except BridgeError as error:
        code, status = error.code, error.status
    except asyncio.CancelledError:
        if options.cancel_event is None or not options.cancel_event.is_set():
            raise
        code = BridgeErrorCode.ABORTED
    except Exception:
        pass
    # Raised here, outside the handlers, so that it does not hold the library's error.
    _fail(code, status)
