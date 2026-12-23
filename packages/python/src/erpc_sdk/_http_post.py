"""Send one body once, and read the answer within a deadline and a size limit.

The transports of Bitcoin, NEAR, TRON, Sui, and the EVM chains share it. The two classes at the
end are the base of the transports of Bitcoin, NEAR, and Sui.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Iterable, Mapping
from typing import TypeVar
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx

from ._exact_json import encode_exact_json
from ._failure import http_error, transport_error
from ._http_request import _request_headers, _run_with_deadline
from ._log_privacy import HTTP_LIBRARY_ERRORS, private_logs
from .bitcoin_codec import BITCOIN_RESPONSE_LIMITS
from .config import RpcEndpointConfig, direct_endpoint_redactions
from .errors import (
    ErpcConfigError,
    ErpcHttpError,
    ErpcInvalidResponseError,
    ErpcNotConfiguredError,
    ErpcTransportError,
)
from .types import RequestOptions

T = TypeVar("T")


def _validate_http_url(value: str) -> str:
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


def _with_api_key(value: str, api_key: str | None) -> str:
    """Replace every ``api-key`` parameter of a URL by this one, or drop them for None."""
    parsed = urlsplit(value)
    pairs = [
        (name, item)
        for name, item in parse_qsl(parsed.query, keep_blank_values=True)
        if name.lower() != "api-key"
    ]
    if api_key is not None:
        pairs.append(("api-key", api_key))
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urlencode(pairs), ""))


def _bearer_headers(headers: Mapping[str, str], api_key: str) -> dict[str, str]:
    """The caller's headers with the API key in place of their own authorization."""
    values = {
        name: value for name, value in dict(headers).items() if name.lower() != "authorization"
    }
    values["authorization"] = f"Bearer {api_key}"
    return values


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
    read: Callable[[httpx.Response], Awaitable[T]],
    unreachable: str = "Unable to reach ERPC",
) -> T:
    """Send one body once, without following a redirect. ``read`` takes the open answer."""
    response: httpx.Response | None = None
    failure: ErpcHttpError | ErpcInvalidResponseError | ErpcTransportError
    try:
        request = httpx.Request("POST", url, headers=headers, content=body)
        response = await http_client.send(request, auth=None, follow_redirects=False, stream=True)
        return await read(response)
    except (ErpcHttpError, ErpcInvalidResponseError, ErpcTransportError) as error:
        failure = error
    except HTTP_LIBRARY_ERRORS as error:
        failure = transport_error(error, unreachable)
    finally:
        await _close_response(response)
    raise failure


async def _post_once(
    http_client: httpx.AsyncClient,
    url: str,
    headers: httpx.Headers,
    body: bytes,
    timeout: float,
    options: RequestOptions,
    redactions: Iterable[str],
) -> str:
    """Send one JSON body, and return the text of the answer."""
    deadline = asyncio.get_running_loop().time() + timeout

    async def read(response: httpx.Response) -> str:
        if not response.is_success:
            raise await http_error(response, redactions, deadline)
        return await _read_stream_text(
            response, max_bytes=BITCOIN_RESPONSE_LIMITS.decoded_entity_bytes
        )

    return await _run_with_deadline(
        _send_and_read(http_client, url, headers, body, read), timeout, options
    )


class _ServiceTransport:
    """One service endpoint, what is sent to it, and the HTTP client that sends it.

    Without an API key or a direct endpoint there is no target, and every call fails locally.
    """

    def __init__(
        self,
        *,
        api_key: str | None,
        timeout: float,
        http_client: httpx.AsyncClient | None,
        namespace: str,
    ) -> None:
        self._api_key = api_key.strip() if isinstance(api_key, str) and api_key.strip() else None
        self._timeout = float(timeout)
        if self._timeout <= 0:
            raise ErpcConfigError("timeout must be positive")
        self._namespace = namespace
        self._http_client = http_client or httpx.AsyncClient(timeout=None, follow_redirects=False)
        self._owns_http_client = http_client is None
        self._target = ""
        self._request_headers = httpx.Headers()
        self._redactions: tuple[str, ...] = ()

    @property
    def endpoint(self) -> str:
        return _origin_root(self._target) if self._target else ""

    def _use(
        self,
        target: str,
        headers: Mapping[str, str],
        redactions: tuple[str, ...],
        content_type: str = "application/json",
    ) -> None:
        """Set the one endpoint that every call goes to."""
        self._target = target
        self._redactions = redactions
        self._request_headers = _request_headers(headers, content_type=content_type)

    def _ensure_configured(self) -> None:
        if not self._target:
            raise ErpcNotConfiguredError(self._namespace)

    async def close(self) -> None:
        if self._owns_http_client:
            await self._http_client.aclose()


class _JsonRpcServiceTransport(_ServiceTransport):
    """One HTTP POST per JSON-RPC request or batch, with exact numbers."""

    def __init__(
        self,
        *,
        api_key: str | None,
        timeout: float,
        http_client: httpx.AsyncClient | None,
        namespace: str,
        max_batch_size: int,
    ) -> None:
        super().__init__(
            api_key=api_key, timeout=timeout, http_client=http_client, namespace=namespace
        )
        self._max_batch_size = max_batch_size
        self._next_id = 1

    def _use_direct(
        self, endpoint: RpcEndpointConfig | str, headers: Mapping[str, str] | None, owner: str
    ) -> None:
        """Send to an endpoint of the caller, which never receives the API key."""
        config = (
            endpoint
            if isinstance(endpoint, RpcEndpointConfig)
            else RpcEndpointConfig(endpoint, headers=headers or {})
        )
        if config.websocket_url is not None:
            raise ErpcConfigError(f"{owner} does not support WebSocket URLs")
        self._use(config.http_url, config.headers, direct_endpoint_redactions(config))

    def _id(self) -> int:
        request_id = self._next_id
        self._next_id = 1 if request_id >= 2_147_483_647 else request_id + 1
        return request_id

    async def _post_text(self, body: object, options: RequestOptions) -> str:
        return await _post_once(
            self._http_client,
            self._target,
            self._request_headers,
            encode_exact_json(body),
            self._timeout,
            options,
            self._redactions,
        )
