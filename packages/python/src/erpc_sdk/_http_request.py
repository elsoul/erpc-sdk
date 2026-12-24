"""One HTTP request of the JSON-RPC and REST transports: build it, send it once, read its JSON."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Iterable, Mapping
from contextlib import suppress
from typing import Any, TypeVar

import httpx

from ._failure import http_error, transport_error
from ._log_privacy import HTTP_LIBRARY_ERRORS, private_logs
from .config import _checked_headers
from .errors import (
    ErpcAbortedError,
    ErpcConfigError,
    ErpcInvalidResponseError,
    ErpcTimeoutError,
    ErpcTransportError,
)
from .types import RequestOptions

T = TypeVar("T")

# What is raised for a header, a URL, or a body that HTTP cannot carry. `AttributeError` is for a
# header that is not text.
REQUEST_ERRORS = (AttributeError, TypeError, ValueError, httpx.InvalidURL)
JSON_HEADERS = {"accept": "application/json", "content-type": "application/json"}


def _response_json(response: httpx.Response) -> object:
    """Parse a response without retaining parser context or response bodies."""
    with suppress(RecursionError, ValueError):
        return response.json()
    # Raising after leaving the native parser's exception handler keeps
    # its body and context out of the public SDK error.
    raise ErpcInvalidResponseError("ERPC returned malformed JSON")


def _merged_headers(headers: Mapping[str, str], own: Mapping[str, str]) -> list[tuple[str, str]]:
    """Put the headers of the SDK after those of the caller, and keep the last of each name.

    A name is the same in any case. The two stay apart until here, because a dict that joins
    them keeps the place of a name that it has already. Spaces around a value do not belong to it.
    """
    pairs = (*headers.items(), *own.items())
    return list({name.lower(): (name, value.strip()) for name, value in pairs}.values())


def _request_headers(
    headers: Mapping[str, str],
    own: Mapping[str, str] = JSON_HEADERS,
    *,
    owner: str = "HTTP",
) -> httpx.Headers:
    """Build the headers of one request without retaining native construction errors."""
    checked = _checked_headers(headers, owner)
    with suppress(UnicodeError):  # An API key may have a letter outside ASCII.
        return httpx.Headers(_merged_headers(checked, own))
    raise ErpcConfigError(f"{owner} headers must contain valid HTTP values")


def _direct_request(endpoint: str, headers: httpx.Headers, body: object) -> httpx.Request:
    """Build a direct request while discarding URL/body construction details."""
    construction_error: ErpcTransportError | None = None
    try:
        request = httpx.Request("POST", endpoint, headers=headers, json=body)
    except REQUEST_ERRORS:
        construction_error = ErpcTransportError("Unable to construct direct HTTP request")
    if construction_error is not None:
        raise construction_error
    return request


def _ensure_open(client: httpx.AsyncClient) -> None:
    """Fail when the program has closed the client, before a call or while it waited."""
    # The tests of a program may pass a mock, which has another value here, or none.
    if getattr(client, "is_closed", False) is True:
        raise ErpcTransportError("HTTP client is closed")


async def _cancel_task(task: asyncio.Future[Any]) -> None:
    """Cancel a task, and wait until it has ended."""
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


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
                raise ErpcAbortedError
            cancel_task = asyncio.create_task(options.cancel_event.wait())
            done, _ = await asyncio.wait({task, cancel_task}, return_when=asyncio.FIRST_COMPLETED)
            if cancel_task in done:
                raise ErpcAbortedError
            return await task
    except TimeoutError:
        await _cancel_task(task)
    except (ErpcAbortedError, asyncio.CancelledError):
        # What is cancelled may be the caller's own task. The request ends with it.
        await _cancel_task(task)
        raise
    finally:
        if cancel_task is not None:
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
    own: Mapping[str, str],
    json: object = None,
) -> httpx.Request:
    """Build a hosted request. An error that quotes a header or the URL is replaced."""
    with suppress(UnicodeError, httpx.InvalidURL):
        return client.build_request(
            method, url, params=params, headers=_merged_headers(headers, own), json=json
        )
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
    rpc_key: bool = False,
) -> httpx.Response:
    """Send one request once, without following a redirect."""

    async def send() -> httpx.Response:
        _ensure_open(client)
        auth = None if direct else httpx.USE_CLIENT_DEFAULT
        return await client.send(request, auth=auth, follow_redirects=False)

    response: httpx.Response | None = None
    failure: ErpcTransportError | None = None
    try:
        response = await _run_with_deadline(send(), timeout, options)
    except HTTP_LIBRARY_ERRORS as error:
        failure = transport_error(error)
    if response is None:
        # Raised here, outside the handler, so that it does not hold the library's error.
        _ensure_open(client)
        raise failure or ErpcTransportError()
    if not response.is_success:
        raise await http_error(response, redactions, rpc_key=rpc_key)
    return response
