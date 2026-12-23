"""Send one body once, and read the answer within a deadline and a size limit.

The transports of Bitcoin, NEAR, TRON, Sui, and the EVM chains share it.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Iterable
from typing import Any, cast
from urllib.parse import urlsplit, urlunsplit

import httpx

from ._failure import http_error, transport_error
from ._log_privacy import HTTP_LIBRARY_ERRORS, private_logs
from .bitcoin_codec import BITCOIN_RESPONSE_LIMITS
from .errors import (
    ErpcAbortedError,
    ErpcConfigError,
    ErpcHttpError,
    ErpcInvalidResponseError,
    ErpcTimeoutError,
    ErpcTransportError,
)
from .types import RequestOptions


def _validate_http_url(value: str, *, direct: bool) -> str:
    error: ErpcConfigError | None = None
    try:
        parsed = urlsplit(value)
        _ = parsed.port
    except (TypeError, ValueError):
        error = ErpcConfigError("HTTP endpoint must be an absolute HTTP(S) URL")
    if error is not None:
        raise error
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc or not parsed.hostname:
        raise ErpcConfigError("HTTP endpoint must be an absolute HTTP(S) URL")
    if "@" in parsed.netloc or parsed.username is not None or parsed.password is not None:
        raise ErpcConfigError("HTTP endpoint must not contain userinfo")
    if parsed.fragment != "" or "#" in value:
        raise ErpcConfigError("HTTP endpoint must not contain a fragment")
    if direct:
        return value
    return value


def _origin_root(value: str) -> str:
    parsed = urlsplit(value)
    return urlunsplit((parsed.scheme, parsed.netloc, "/", "", ""))


def _append_path(root: str, suffix: str) -> str:
    parsed = urlsplit(root)
    base = parsed.path.rstrip("/")
    suffix = suffix.strip("/")
    path = f"{base}/{suffix}" if base else f"/{suffix}"
    return urlunsplit((parsed.scheme, parsed.netloc, path, parsed.query, ""))


async def _run_with_deadline(
    awaitable: Awaitable[Any],
    timeout: float,
    options: RequestOptions,
) -> Any:
    """Wait for headers and body under one total timeout/cancellation scope."""

    task = asyncio.ensure_future(awaitable)
    cancel_task: asyncio.Task[bool] | None = None
    timed_out = False
    try:
        async with asyncio.timeout(timeout):
            if options.cancel_event is None:
                return await task
            if options.cancel_event.is_set():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                raise ErpcAbortedError()
            cancel_task = asyncio.create_task(options.cancel_event.wait())
            done, _ = await asyncio.wait({task, cancel_task}, return_when=asyncio.FIRST_COMPLETED)
            if cancel_task in done:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                raise ErpcAbortedError()
            cancel_task.cancel()
            return await task
    except TimeoutError:
        timed_out = True
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    finally:
        if cancel_task is not None and not cancel_task.done():
            cancel_task.cancel()
    if timed_out:
        raise ErpcTimeoutError(timeout)


async def _read_stream_text(
    response: httpx.Response,
    *,
    max_bytes: int,
) -> str:
    chunks: list[bytes] = []
    byte_count = 0
    invalid = False
    failure: ErpcTransportError | None = None
    try:
        async for chunk in response.aiter_bytes():
            next_count = byte_count + len(chunk)
            if next_count > max_bytes:
                invalid = True
                break
            byte_count = next_count
            chunks.append(chunk)
    except ErpcInvalidResponseError:
        invalid = True
    except UnicodeDecodeError:
        invalid = True
    except httpx.HTTPError as error:
        failure = transport_error(error)
    if failure is not None:
        raise failure
    if invalid:
        raise ErpcInvalidResponseError()
    body = b"".join(chunks)
    try:
        return body.decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        pass
    raise ErpcInvalidResponseError()


async def _close_response(response: httpx.Response | None) -> None:
    if response is None:
        return
    try:
        await response.aclose()
    except (httpx.HTTPError, RuntimeError):
        # Closing is best-effort after an already failed stream/cancellation.
        return


@private_logs
async def _send_and_read(
    http_client: httpx.AsyncClient,
    url: str,
    headers: httpx.Headers,
    body: bytes,
    redactions: Iterable[str],
    deadline: float,
) -> str:
    response: httpx.Response | None = None
    response_text: str | None = None
    failure: ErpcHttpError | ErpcInvalidResponseError | ErpcTransportError | None = None
    try:
        request = httpx.Request("POST", url, headers=headers, content=body)
        response = await http_client.send(request, auth=None, follow_redirects=False, stream=True)
        if not response.is_success:
            raise await http_error(response, redactions, deadline)
        response_text = await _read_stream_text(
            response, max_bytes=BITCOIN_RESPONSE_LIMITS.decoded_entity_bytes
        )
    except (ErpcHttpError, ErpcInvalidResponseError, ErpcTransportError) as error:
        failure = error
    except HTTP_LIBRARY_ERRORS as error:
        failure = transport_error(error)
    finally:
        await _close_response(response)
    if failure is not None:
        raise failure
    if response_text is None:
        raise ErpcTransportError()
    return response_text


async def _post_once(
    http_client: httpx.AsyncClient,
    url: str,
    headers: httpx.Headers,
    body: bytes,
    timeout: float,
    options: RequestOptions,
    redactions: Iterable[str],
) -> str:
    """Send one JSON body once, without following a redirect, and return the answer's text."""
    deadline = asyncio.get_running_loop().time() + timeout
    text = await _run_with_deadline(
        _send_and_read(http_client, url, headers, body, redactions, deadline), timeout, options
    )
    return cast(str, text)
