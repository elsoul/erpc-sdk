"""One provider call: its URL, cancellation, timeout, and bounded body."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from typing import TypeVar, cast
from urllib.parse import urlsplit, urlunsplit

import httpx

from ..types import RequestOptions
from ._errors import BridgeError, BridgeErrorCode, _fail
from ._request import MAX_RESPONSE_BYTES


def _endpoint_with_path(endpoint: str, path: str) -> str:
    parsed = urlsplit(endpoint)
    return urlunsplit(
        (
            parsed.scheme,
            parsed.netloc,
            f"{parsed.path.rstrip('/')}/{path.lstrip('/')}",
            "",
            "",
        )
    )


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


async def _cancel_task(task: asyncio.Task[object]) -> None:
    if not task.done():
        task.cancel()
    await asyncio.gather(task, return_exceptions=True)


_T = TypeVar("_T")


async def _await_provider(
    task: asyncio.Task[_T],
    timeout: float,
    options: RequestOptions,
) -> _T:
    cancel_event = options.cancel_event
    if cancel_event is not None and cancel_event.is_set():
        await _cancel_task(cast(asyncio.Task[object], task))
        _fail(BridgeErrorCode.ABORTED)
    cancel_task: asyncio.Task[bool] | None = None
    try:
        if cancel_event is None:
            timed_out = False
            try:
                return await asyncio.wait_for(task, timeout)
            except TimeoutError:
                await _cancel_task(cast(asyncio.Task[object], task))
                timed_out = True
            if timed_out:
                _fail(BridgeErrorCode.TIMEOUT)
        assert cancel_event is not None
        cancel_task = asyncio.create_task(cancel_event.wait())
        done, _ = await asyncio.wait(
            {task, cancel_task}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED
        )
        if not done:
            await _cancel_task(cast(asyncio.Task[object], task))
            _fail(BridgeErrorCode.TIMEOUT)
        if cancel_task in done:
            await _cancel_task(cast(asyncio.Task[object], task))
            _fail(BridgeErrorCode.ABORTED)
        return await task
    except asyncio.CancelledError:
        await _cancel_task(cast(asyncio.Task[object], task))
        raise
    finally:
        if cancel_task is not None and not cancel_task.done():
            cancel_task.cancel()
        if cancel_task is not None:
            await asyncio.gather(cancel_task, return_exceptions=True)


async def _read_provider_body(response: httpx.Response) -> str:
    chunks = bytearray()
    read_failed = False
    try:
        async for chunk in response.aiter_bytes():
            if len(chunks) + len(chunk) > MAX_RESPONSE_BYTES:
                _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
            chunks.extend(chunk)
    except BridgeError:
        raise
    except Exception:
        read_failed = True
    if read_failed:
        _fail(BridgeErrorCode.PROVIDER_TRANSPORT)
    try:
        return bytes(chunks).decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        decode_failed = True
    else:
        decode_failed = False
    if decode_failed:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    return ""
