"""Make a source-swap plan from a quote."""

from __future__ import annotations

import copy
import time
from collections.abc import Mapping
from typing import cast

from ..bridge._build import _build_route_from_quote, _validate_raw_quote_for_build
from ..bridge._config import _NormalizedBridgeConfig
from ..bridge._errors import BridgeError, BridgeErrorCode, _fail
from ..bridge._request import (
    DEFAULT_BUILDER_ENDPOINT,
    DEFAULT_EXPLORER_ENDPOINT,
    ETHEREUM_CHAIN_ID,
    SOLANA_CHAIN_ID,
    SOLANA_SWIFT_PROGRAM,
)
from ..bridge._types import MayanSwiftV2Quote
from ..types import DEFAULT_REQUEST_OPTIONS, RequestOptions
from ._address import (
    _associated_token_address,
    _find_program_address,
    _normalize_local_address,
    _uint64,
)
from ._encoding import _hex_to_bytes, _local_invalid, _sha256_hex, _write_uint16_le
from ._order import _hash_order, _parse_source_quote, _plan_hash, _quote_binding_hash
from ._plan_check import _validate_source_swap_envelope
from ._route import (
    _raw_number_lexeme,
    _validate_destination_minimum_compatibility,
    _validate_local_route,
)
from ._source_swap import _fetch_source_swap, _source_endpoint, _source_swap_url
from ._types import (
    ETHEREUM_FORWARDER_PROVIDER,
    MAYAN_ORACLE_SDK_VERSION,
    NONCE_RE,
    LocalRuntime,
    MayanSwiftV2LocalSourceSwapPlan,
    MayanSwiftV2SourceSwapPlan,
    _LocalTransportError,
    _LocalValidationError,
)


def _context_mapping(value: object, *, build: bool) -> Mapping[str, object]:
    if not isinstance(value, Mapping):
        _local_invalid()
    result = cast(Mapping[str, object], value)
    expected = {
        "destinationAddress",
        "orderNonce",
        "quote",
        "sourceSwapPlan",
        "swapperAddress",
    }
    if not build:
        expected.remove("sourceSwapPlan")
    if set(result) != expected:
        _local_invalid()
    return result


def _validate_local_expiry(quote: Mapping[str, object], runtime: LocalRuntime) -> None:
    deadline = _uint64(quote["deadline"], positive=True)
    if int(time.time()) + runtime.minimum_quote_validity_seconds > deadline:
        _fail(BridgeErrorCode.QUOTE_EXPIRED)


def _revalidate_local_quote(
    value: object,
    runtime: LocalRuntime,
) -> MayanSwiftV2Quote:
    """Run the hosted quote parser locally before any local transport.

    Local construction accepts a caller-supplied hosted quote, so it must
    preserve the exact caller snapshot while reusing the existing strict
    route/raw parser.  The parser is pure and the configured client is never
    used here; only the local clock and validity margin are consulted.
    """

    if not isinstance(value, Mapping):
        _local_invalid()
    source = cast(MayanSwiftV2Quote, value)
    original = cast(MayanSwiftV2Quote, copy.deepcopy(dict(source)))
    raw_quote = original["rawSignedQuoteJson"]
    if not isinstance(raw_quote, str):
        _local_invalid()
    validation_quote = cast(MayanSwiftV2Quote, copy.deepcopy(dict(original)))
    validation_quote["rawSignedQuoteJson"] = raw_quote.rstrip(" \t\r\n")
    config = _NormalizedBridgeConfig(
        builder_endpoint=DEFAULT_BUILDER_ENDPOINT,
        explorer_endpoint=DEFAULT_EXPLORER_ENDPOINT,
        builder_api_key=None,
        allow_unauthenticated_build=True,
        minimum_quote_validity_seconds=runtime.minimum_quote_validity_seconds,
        timeout=runtime.timeout,
        http_client=runtime.http_client,
        owns_http_client=False,
        local_build=runtime.local_build,
    )
    try:
        hosted_route, normalized = _build_route_from_quote(validation_quote)
        _validate_raw_quote_for_build(normalized, hosted_route, config)
        return original
    except BridgeError as error:
        if error.code == BridgeErrorCode.QUOTE_EXPIRED:
            raise
        _local_invalid()
    except Exception:
        _local_invalid()


async def prepare_source_swap(
    context: object,
    runtime: LocalRuntime,
    options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
) -> MayanSwiftV2SourceSwapPlan:
    try:
        value = _context_mapping(context, build=False)
        quote = _revalidate_local_quote(value.get("quote"), runtime)
        route = _validate_local_route(quote)
        parsed_quote = _parse_source_quote(quote, route)
        swapper_address = _normalize_local_address(
            value.get("swapperAddress"), route.source_chain_id
        )
        destination_address = _normalize_local_address(
            value.get("destinationAddress"), route.destination_chain_id
        )
        order_nonce = value.get("orderNonce")
        if not isinstance(order_nonce, str) or NONCE_RE.fullmatch(order_nonce) is None:
            _local_invalid()
        _validate_destination_minimum_compatibility(
            parsed_quote.root, quote["minimumAmountOut"]
        )
        _validate_local_expiry(quote, runtime)
        raw_quote = quote["rawSignedQuoteJson"]
        raw_quote_sha256 = _sha256_hex(raw_quote)
        order_hash = _hash_order(
            quote,
            route,
            swapper_address,
            destination_address,
            order_nonce,
            parsed_quote.cancel_fee,
            parsed_quote.refund_fee,
            parsed_quote.mode,
        )
        binding = _quote_binding_hash(
            route,
            quote,
            raw_quote_sha256,
            order_nonce,
            swapper_address,
            destination_address,
        )
    except BridgeError:
        raise
    except _LocalValidationError:
        _fail(BridgeErrorCode.LOCAL_PLAN_INVALID)
    except Exception:
        _fail(BridgeErrorCode.LOCAL_PLAN_INVALID)

    source_swap: MayanSwiftV2LocalSourceSwapPlan
    if route.is_usdc:
        source_swap = {"kind": "none"}
    else:
        source_failure_code: BridgeErrorCode | None = None
        source_failure_status: int | None = None
        try:
            endpoint = _source_endpoint(runtime.local_build)
            raw_from_token = parsed_quote.raw.get("fromToken")
            if not isinstance(raw_from_token, Mapping):
                _local_invalid()
            if route.source_chain_id == ETHEREUM_CHAIN_ID:
                url = _source_swap_url(
                    endpoint,
                    "evm",
                    (
                        ("forwarderAddress", ETHEREUM_FORWARDER_PROVIDER),
                        ("slippageBps", quote["slippageBps"]),
                        ("fromToken", raw_from_token.get("contract")),
                        ("middleToken", route.source_usdc_address),
                        ("chainName", route.source_name),
                        ("amountIn64", quote["amountIn"]),
                        ("sdkVersion", MAYAN_ORACLE_SDK_VERSION),
                    ),
                )
            else:
                state_address = _find_program_address(
                    (b"STATE_SOURCE", _hex_to_bytes(order_hash), _write_uint16_le(2)),
                    SOLANA_SWIFT_PROGRAM,
                )[0]
                minimum_lexeme = _raw_number_lexeme(parsed_quote.root, "minMiddleAmount")
                try:
                    minimum_number = float(minimum_lexeme)
                except (ValueError, OverflowError):
                    _local_invalid()
                url = _source_swap_url(
                    endpoint,
                    "solana",
                    (
                        ("minMiddleAmount", minimum_number),
                        ("middleToken", route.source_usdc_address),
                        ("userWallet", swapper_address),
                        ("slippageBps", quote["slippageBps"]),
                        ("fromToken", route.source_token_address),
                        ("amountIn64", quote["amountIn"]),
                        ("depositMode", "SWIFT"),
                        ("fillMaxAccounts", False),
                        ("chainName", route.source_name),
                        ("userLedger", state_address),
                        ("sdkVersion", MAYAN_ORACLE_SDK_VERSION),
                    ),
                )
            text, root, raw = await _fetch_source_swap(runtime, url, options)
            if route.source_chain_id == SOLANA_CHAIN_ID:
                state_address = _find_program_address(
                    (b"STATE_SOURCE", _hex_to_bytes(order_hash), _write_uint16_le(2)),
                    SOLANA_SWIFT_PROGRAM,
                )[0]
                state_token_account = _associated_token_address(
                    state_address, route.source_usdc_address, True
                )
            else:
                state_address = ""
                state_token_account = ""
            source_swap = _validate_source_swap_envelope(
                quote,
                route,
                raw,
                state_address,
                state_token_account,
                swapper_address,
                parsed_quote.minimum_intermediate_amount,
            )
            if source_swap["kind"] == "none":
                _local_invalid()
            source_swap["rawResponseSha256"] = _sha256_hex(text)
            source_swap["rawProviderSourceSwapJson"] = text
        except BridgeError as error:
            source_failure_code = error.code
            source_failure_status = error.status
        except (_LocalValidationError, _LocalTransportError):
            source_failure_code = BridgeErrorCode.LOCAL_PLAN_INVALID
        except Exception:
            source_failure_code = BridgeErrorCode.LOCAL_PLAN_INVALID
        if source_failure_code is not None:
            _fail(source_failure_code, source_failure_status)

    plan: MayanSwiftV2SourceSwapPlan = {
        "planKind": "mayan-swift-v2-local-source-swap",
        "providerId": "mayan-swift-v2",
        "capabilityId": route.capability_id,
        "sourceChainId": route.source_chain_id,
        "destinationChainId": route.destination_chain_id,
        "sourceTokenDeploymentId": route.source_token_deployment_id,
        "destinationTokenDeploymentId": route.destination_token_deployment_id,
        "quoteId": quote["quoteId"],
        "rawQuoteSha256": raw_quote_sha256,
        "orderNonce": order_nonce,
        "swapperAddress": swapper_address,
        "destinationAddress": destination_address,
        "orderHash": order_hash,
        "quoteBindingHash": binding,
        "minimumIntermediateAmount": parsed_quote.minimum_intermediate_amount,
        "sourceSwap": source_swap,
        "planHash": _plan_hash(binding, source_swap),
    }
    return plan
