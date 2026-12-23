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


def _direct_headers(headers: Mapping[str, str]) -> httpx.Headers:
    """Build direct headers without retaining native construction errors."""
    construction_error: ErpcConfigError | None = None
    try:
        result = httpx.Headers(headers)
    except (TypeError, UnicodeError, ValueError):
        construction_error = ErpcConfigError(
            "direct endpoint headers must contain valid HTTP values"
        )
    if construction_error is not None:
        raise construction_error
    result["accept"] = "application/json"
    result["content-type"] = "application/json"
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


async def _wait(awaitable: Awaitable[T], timeout: float, options: RequestOptions) -> T:
    request_task = asyncio.ensure_future(awaitable)
    cancel_task: asyncio.Task[bool] | None = None
    try:
        async with asyncio.timeout(timeout):
            if options.cancel_event is None:
                return await request_task
            if options.cancel_event.is_set():
                request_task.cancel()
                raise ErpcAbortedError
            cancel_task = asyncio.create_task(options.cancel_event.wait())
            done, _ = await asyncio.wait(
                {request_task, cancel_task}, return_when=asyncio.FIRST_COMPLETED
            )
            if cancel_task in done:
                request_task.cancel()
                await asyncio.gather(request_task, return_exceptions=True)
                raise ErpcAbortedError
            cancel_task.cancel()
            return await request_task
    except TimeoutError:
        request_task.cancel()
        await asyncio.gather(request_task, return_exceptions=True)
        raise ErpcTimeoutError(timeout) from None
    finally:
        if cancel_task is not None and not cancel_task.done():
            cancel_task.cancel()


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
        response = await _wait(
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
