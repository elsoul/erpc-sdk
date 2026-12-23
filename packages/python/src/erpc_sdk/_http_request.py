"""One HTTP request of the JSON-RPC and REST transports: build it, send it once, read its JSON."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Iterable, Mapping
from contextlib import suppress
from typing import TypeVar

import httpx

from ._failure import http_error, transport_error
from ._log_privacy import HTTP_LIBRARY_ERRORS, private_logs
from .errors import (
    ErpcAbortedError,
    ErpcConfigError,
    ErpcInvalidResponseError,
    ErpcTimeoutError,
    ErpcTransportError,
)
from .types import RequestOptions

T = TypeVar("T")


def _response_json(response: httpx.Response) -> object:
    """Parse a response without retaining parser context or response bodies."""
    parse_error: ErpcInvalidResponseError | None = None
    try:
        value = response.json()
    except ValueError:
        parse_error = ErpcInvalidResponseError("ERPC returned malformed JSON")
    if parse_error is not None:
        # Raising after leaving the native parser's exception handler keeps
        # its body and context out of the public SDK error.
        raise parse_error
    return value


def _request_headers(
    headers: Mapping[str, str],
    *,
    owner: str = "HTTP",
    content_type: str = "application/json",
) -> httpx.Headers:
    """Build the headers of one request without retaining native construction errors."""
    construction_error: ErpcConfigError | None = None
    try:
        result = httpx.Headers(dict(headers))
    except (TypeError, UnicodeError, ValueError):
        construction_error = ErpcConfigError(f"{owner} headers must contain valid HTTP values")
    if construction_error is not None:
        raise construction_error
    result["accept"] = content_type
    result["content-type"] = content_type
    return result


def _direct_request(endpoint: str, headers: httpx.Headers, body: object) -> httpx.Request:
    """Build a direct request while discarding URL/body construction details."""
    construction_error: ErpcTransportError | None = None
    try:
        request = httpx.Request("POST", endpoint, headers=headers, json=body)
    except (TypeError, UnicodeError, ValueError, httpx.InvalidURL):
        construction_error = ErpcTransportError("Unable to construct direct HTTP request")
    if construction_error is not None:
        raise construction_error
    return request


async def _run_with_deadline(
    awaitable: Awaitable[T], timeout: float, options: RequestOptions
) -> T:
    """Wait for one awaitable under one total timeout and cancellation scope."""
    task = asyncio.ensure_future(awaitable)
    cancel_task: asyncio.Task[bool] | None = None
    try:
        async with asyncio.timeout(timeout):
            if options.cancel_event is None:
                return await task
            if options.cancel_event.is_set():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                raise ErpcAbortedError
            cancel_task = asyncio.create_task(options.cancel_event.wait())
            done, _ = await asyncio.wait({task, cancel_task}, return_when=asyncio.FIRST_COMPLETED)
            if cancel_task in done:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                raise ErpcAbortedError
            cancel_task.cancel()
            return await task
    except TimeoutError:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    finally:
        if cancel_task is not None and not cancel_task.done():
            cancel_task.cancel()
    # Raised here, outside the handler, so that it does not hold the native error.
    raise ErpcTimeoutError(timeout)


def _hosted_request(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    params: Mapping[str, str] | httpx.QueryParams,
    headers: Mapping[str, str],
    json: object = None,
) -> httpx.Request:
    """Build a hosted request. An error that quotes a header or the URL is replaced."""
    with suppress(UnicodeError, httpx.InvalidURL):
        return client.build_request(method, url, params=params, headers=headers, json=json)
    raise ErpcTransportError("Unable to construct HTTP request")


@private_logs
async def _send_once(
    client: httpx.AsyncClient,
    request: httpx.Request,
    timeout: float,
    options: RequestOptions,
    *,
    redactions: Iterable[str],
    direct: bool = False,
) -> httpx.Response:
    """Send one request once, without following a redirect."""
    response: httpx.Response | None = None
    failure: ErpcTransportError | None = None
    try:
        response = await _run_with_deadline(
            client.send(
                request,
                auth=None if direct else httpx.USE_CLIENT_DEFAULT,
                follow_redirects=False,
            ),
            timeout,
            options,
        )
    except HTTP_LIBRARY_ERRORS as error:
        failure = transport_error(error)
    if response is None:
        # Raised here, outside the handler, so that it does not hold the library's error.
        raise failure or ErpcTransportError()
    if not response.is_success:
        raise await http_error(response, redactions)
    return response
