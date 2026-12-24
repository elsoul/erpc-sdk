"""HTTP transport for the TRON node HTTP API."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from decimal import Decimal
from typing import TypeAlias, TypeVar, cast

import httpx

from ._exact_json import encode_exact_json, parse_exact_json
from ._http_post import _append_path, _post_once, _with_api_key
from ._http_request import _request_headers
from ._service_rpc import Argument, PendingServiceRequest, service_params
from .config import RpcEndpointConfig, direct_endpoint_redactions, hosted_redactions
from .config._endpoints import _origin_url
from .errors import ErpcNotConfiguredError
from .types import DEFAULT_REQUEST_OPTIONS, RequestOptions

T = TypeVar("T")

TronJsonValue: TypeAlias = (
    None | bool | int | Decimal | str | list["TronJsonValue"] | dict[str, "TronJsonValue"]
)


class TronHttpTransport:
    """One POST per call, to a path under the endpoint.

    A string endpoint is hosted and needs the API key; an ``RpcEndpointConfig`` is
    caller-owned and never receives it. Without an endpoint every call fails locally.
    """

    def __init__(
        self,
        *,
        endpoint: RpcEndpointConfig | str | None = None,
        api_key: str | None = None,
        headers: Mapping[str, str] | None = None,
        timeout: float = 30.0,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        if isinstance(endpoint, RpcEndpointConfig):
            self._target = endpoint.http_url
            headers = endpoint.headers
            self._redactions = direct_endpoint_redactions(endpoint)
        else:
            self._target = _with_api_key(endpoint, api_key) if endpoint and api_key else ""
            self._redactions = hosted_redactions(api_key, headers or {}, self._target)
        self._request_headers = _request_headers(headers or {}) if self._target else httpx.Headers()
        self._sends_rpc_key = not isinstance(endpoint, RpcEndpointConfig)
        self._timeout = timeout
        self._http_client = http_client

    @property
    def endpoint(self) -> str:
        return _origin_url(self._target) if self._target else ""

    async def post(
        self,
        path: str,
        body: Mapping[str, object],
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> TronJsonValue:
        """Post one body; an answer with an ``Error`` or ``code`` is returned as it is."""
        if not self._target or self._http_client is None:
            raise ErpcNotConfiguredError("tron.wallet")
        text = await _post_once(
            self._http_client,
            _append_path(self._target, path),
            self._request_headers,
            encode_exact_json(body),
            self._timeout,
            options,
            self._redactions,
            rpc_key=self._sends_rpc_key,
        )
        return cast(TronJsonValue, parse_exact_json(text))


def as_tron_json(value: object) -> TronJsonValue:
    return cast(TronJsonValue, value)


class TronPendingRequest(PendingServiceRequest[T]):
    """An inert TRON HTTP request; network I/O begins only when ``send`` is awaited."""

    __slots__ = ()


class TronHttpMethods:
    """Base of the generated TRON HTTP methods."""

    __slots__ = ("_transport",)

    def __init__(self, transport: TronHttpTransport) -> None:
        self._transport = transport

    @property
    def endpoint(self) -> str:
        return self._transport.endpoint

    def _call(
        self,
        path: str,
        decoder: Callable[[object], T],
        arguments: Sequence[Argument],
    ) -> TronPendingRequest[T]:
        body = cast(dict[str, object], service_params(arguments, named=True))

        async def execute(options: RequestOptions) -> T:
            return decoder(await self._transport.post(path, body, options))

        pending = TronPendingRequest(execute)
        pending._calls = ({"method": path},)
        return pending


__all__ = ["TronHttpTransport"]
