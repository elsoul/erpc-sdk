"""The bridge client and its factory."""

from __future__ import annotations

import asyncio
import copy
import json
from collections.abc import Mapping
from contextlib import suppress
from typing import TYPE_CHECKING, cast
from urllib.parse import quote as url_quote

import httpx

from .._log_privacy import private_logs
from ..types import DEFAULT_REQUEST_OPTIONS, RequestOptions
from ._build import (
    _build_route_from_quote,
    _normalize_chain_address,
    _normalize_destination_address,
    _reject_address_from_other_chain,
    _validate_build_response,
    _validate_raw_quote_for_build,
)
from ._capabilities import _validate_route
from ._config import MayanSwiftV2BridgeConfig, _config_from_value, _NormalizedBridgeConfig
from ._errors import BridgeError, BridgeErrorCode, _fail
from ._http import _await_provider, _endpoint_with_path, _read_provider_body, _request_options
from ._provider_quote import _ensure_quote_deadline
from ._quote import _quote_from_response
from ._request import ETHEREUM_CHAIN_ID, _mapping, _normalize_positive_uint64
from ._status import _normalize_status_request, _status_from_response
from ._strict_json import _parse_provider_response
from ._types import MayanSwiftV2Build, MayanSwiftV2Quote, MayanSwiftV2Status

if TYPE_CHECKING:
    from ..bridge_local import LocalRuntime, MayanSwiftV2LocalBuild, MayanSwiftV2SourceSwapPlan


class MayanSwiftV2BridgeClient:
    """Async standalone client for the reviewed EURC and native USDC directions."""

    def __init__(
        self,
        config: MayanSwiftV2BridgeConfig | Mapping[str, object] | None = None,
        *,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        public_config, selected_client = _config_from_value(config, http_client)
        owns = selected_client is None
        client = (
            selected_client
            if selected_client is not None
            else httpx.AsyncClient(timeout=None, follow_redirects=False)
        )
        self._config = _NormalizedBridgeConfig(
            builder_endpoint=public_config.builder_endpoint,
            explorer_endpoint=public_config.explorer_endpoint,
            builder_api_key=public_config.builder_api_key,
            allow_unauthenticated_build=public_config.allow_unauthenticated_build,
            minimum_quote_validity_seconds=public_config.minimum_quote_validity_seconds,
            timeout=public_config.timeout,
            http_client=client,
            owns_http_client=owns,
            local_build=public_config.local_build,
        )
        self._closed = False

    async def _provider_request(
        self,
        endpoint: str,
        method: str,
        body: str | None,
        *,
        include_builder_key: bool,
        operation: str,
        options: RequestOptions,
    ) -> tuple[str, int]:
        if options.cancel_event is not None and options.cancel_event.is_set():
            _fail(BridgeErrorCode.ABORTED)
        headers: dict[str, str] = {"accept": "application/json"}
        if body is not None:
            headers["content-type"] = "application/json"
        if include_builder_key and self._config.builder_api_key is not None:
            headers["x-api-key"] = self._config.builder_api_key
        request_failed = False
        try:
            request = httpx.Request(
                method,
                endpoint,
                headers=headers,
                content=body.encode("utf-8") if body is not None else None,
            )
        except (TypeError, UnicodeError, ValueError, httpx.InvalidURL):
            request_failed = True
            request = httpx.Request("GET", "https://invalid.example")
        if request_failed:
            _fail(BridgeErrorCode.PROVIDER_TRANSPORT)

        @private_logs
        async def request_and_read() -> tuple[str, int]:
            response: httpx.Response | None = None
            try:
                response = await self._config.http_client.send(
                    request,
                    auth=None,
                    follow_redirects=False,
                    stream=True,
                )
                status = response.status_code
                if operation == "status" and status == 404:
                    _fail(BridgeErrorCode.STATUS_NOT_FOUND)
                if 300 <= status < 400:
                    _fail(BridgeErrorCode.PROVIDER_TRANSPORT)
                if operation == "build" and status in {401, 403}:
                    _fail(BridgeErrorCode.PROVIDER_AUTH_REQUIRED)
                if status not in {200, 201}:
                    _fail(BridgeErrorCode.PROVIDER_HTTP, status)
                return await _read_provider_body(response), status
            finally:
                if response is not None:
                    with suppress(Exception):
                        await response.aclose()

        provider_failed = False
        try:
            task = asyncio.create_task(request_and_read())
            result = await _await_provider(task, self._config.timeout, options)
        except BridgeError:
            raise
        except asyncio.CancelledError:
            if options.cancel_event is not None and options.cancel_event.is_set():
                _fail(BridgeErrorCode.ABORTED)
            raise
        except httpx.HTTPError:
            provider_failed = True
        except Exception:
            provider_failed = True
        if provider_failed:
            _fail(BridgeErrorCode.PROVIDER_TRANSPORT)
        if options.cancel_event is not None and options.cancel_event.is_set():
            _fail(BridgeErrorCode.ABORTED)
        return result

    async def quote_exact_input(
        self,
        request: object,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> list[MayanSwiftV2Quote]:
        """Fetch all valid provider Swift v2 quotes for one exact route."""

        route = _validate_route(request)
        quote_body = json.dumps(
            {
                "fromToken": route.facts.source_token_address,
                "fromChain": route.facts.source_name,
                "toToken": route.facts.destination_token_address,
                "toChain": route.facts.destination_name,
                "amountIn64": route.request["amountIn"],
                "slippageBps": route.request["slippageBps"],
                "swift": True,
                "mctp": False,
                "fastMctp": False,
                "wormhole": False,
                "monoChain": False,
                "gasless": False,
                "fullList": True,
                "guaranteedOutput": True,
                "gasDrop": 0,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        )
        normalized_options = _request_options(options)
        text, _ = await self._provider_request(
            _endpoint_with_path(self._config.builder_endpoint, "/quote"),
            "POST",
            quote_body,
            include_builder_key=False,
            operation="quote",
            options=normalized_options,
        )
        root = _parse_provider_response(text)
        return _quote_from_response(root, text, route.request, route.facts, self._config)

    async def build_unsigned(
        self,
        request: object,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> MayanSwiftV2Build:
        """Build one provider unsigned transaction after local quote checks."""

        snapshot = _mapping(request, BridgeErrorCode.INVALID_ARGUMENT)
        if set(snapshot) - {"quote", "swapperAddress", "destinationAddress", "refundAddress"}:
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
        if (
            "quote" not in snapshot
            or "swapperAddress" not in snapshot
            or "destinationAddress" not in snapshot
        ):
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
        try:
            quote_snapshot = cast(MayanSwiftV2Quote, copy.deepcopy(snapshot["quote"]))
        except Exception:
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
        if not isinstance(quote_snapshot, Mapping):
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
        route, normalized_quote = _build_route_from_quote(quote_snapshot)
        _reject_address_from_other_chain(
            snapshot["swapperAddress"], route.facts.source_chain_id
        )
        source_address = _normalize_chain_address(
            snapshot["swapperAddress"],
            route.facts.source_chain_id,
            BridgeErrorCode.INVALID_ARGUMENT,
        )
        destination_address = _normalize_destination_address(
            snapshot["destinationAddress"], route.facts.destination_chain_id
        )
        refund_address: str | None = None
        if "refundAddress" in snapshot:
            refund_address = _normalize_chain_address(
                snapshot["refundAddress"],
                route.facts.source_chain_id,
                BridgeErrorCode.INVALID_ARGUMENT,
            )
        if self._config.builder_api_key is None and not self._config.allow_unauthenticated_build:
            _fail(BridgeErrorCode.PROVIDER_AUTH_REQUIRED)
        quote = _validate_raw_quote_for_build(normalized_quote, route, self._config)
        params: dict[str, object] = {
            "swapperAddress": source_address,
            "destinationAddress": destination_address,
        }
        if route.facts.source_chain_id == ETHEREUM_CHAIN_ID:
            params["signerChainId"] = 1
        if refund_address is not None:
            params["swiftRefundAddress"] = refund_address
        params_json = json.dumps(params, ensure_ascii=False, separators=(",", ":"))
        body = f'{{"quote":{quote["rawSignedQuoteJson"]},"params":{params_json}}}'
        text, _ = await self._provider_request(
            _endpoint_with_path(self._config.builder_endpoint, "/build"),
            "POST",
            body,
            include_builder_key=True,
            operation="build",
            options=_request_options(options),
        )
        root = _parse_provider_response(text)
        _, deadline = _normalize_positive_uint64(quote["deadline"], BridgeErrorCode.QUOTE_EXPIRED)
        _ensure_quote_deadline(deadline, self._config.minimum_quote_validity_seconds)
        return _validate_build_response(root, text, quote, route.facts, source_address)

    async def get_status(
        self,
        request: object,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> MayanSwiftV2Status:
        """Read one indexed source transaction status from Mayan Explorer."""

        normalized = _normalize_status_request(request)
        encoded_hash = url_quote(normalized["sourceTransactionHash"], safe="-._~")
        text, _ = await self._provider_request(
            _endpoint_with_path(
                self._config.explorer_endpoint,
                f"/swap/trx/{encoded_hash}",
            ),
            "GET",
            None,
            include_builder_key=False,
            operation="status",
            options=_request_options(options),
        )
        root = _parse_provider_response(text)
        return _status_from_response(root, text, normalized)

    async def prepare_source_swap(
        self,
        context: object,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> MayanSwiftV2SourceSwapPlan:
        """Prepare a local source-swap plan without invoking hosted ``/build``."""

        from ..bridge_local import prepare_source_swap

        return await prepare_source_swap(
            context,
            self._local_runtime(),
            _request_options(options),
        )

    async def build_local_unsigned(
        self,
        request: object,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> MayanSwiftV2LocalBuild:
        """Construct a local unsigned transaction using configured source RPC."""

        from ..bridge_local import build_local_unsigned

        return await build_local_unsigned(
            request,
            self._local_runtime(),
            _request_options(options),
        )

    async def close(self) -> None:
        """Close an internally created HTTP client; caller clients remain open."""

        if self._closed:
            return
        self._closed = True
        if self._config.owns_http_client:
            await self._config.http_client.aclose()

    def _local_runtime(self) -> LocalRuntime:
        from ..bridge_local import LocalRuntime

        return LocalRuntime(
            local_build=self._config.local_build,
            http_client=self._config.http_client,
            timeout=self._config.timeout,
            minimum_quote_validity_seconds=self._config.minimum_quote_validity_seconds,
        )

    async def __aenter__(self) -> MayanSwiftV2BridgeClient:
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.close()


BridgeClient = MayanSwiftV2BridgeClient


def create_mayan_swift_v2_bridge_client(
    config: MayanSwiftV2BridgeConfig | Mapping[str, object] | None = None,
    *,
    http_client: httpx.AsyncClient | None = None,
) -> MayanSwiftV2BridgeClient:
    """Create a standalone Mayan Swift v2 bridge client."""

    return MayanSwiftV2BridgeClient(config, http_client=http_client)
