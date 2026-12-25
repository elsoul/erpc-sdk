"""The signed quote behind an order, and the bytes and hashes of that order."""

from __future__ import annotations

import math
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, cast

from ..bridge._errors import BridgeErrorCode, _fail
from ..bridge._request import ETHEREUM_CHAIN_ID, MAYAN_USDC_MINT, SOLANA_CHAIN_ID
from ..bridge._strict_json import _MISSING, _JsonNode
from ._address import _native_address_bytes, _uint64
from ._encoding import (
    _concat,
    _hex_to_bytes,
    _keccak_hex,
    _local_invalid,
    _sha256_hex,
    _stable_json,
    _write_uint16_be,
    _write_uint64_be,
    _zero32,
)
from ._route import (
    _exact_intermediate_amount,
    _local_json_object,
    _LocalCapability,
    _node_value,
    _provider_standard,
    _raw_address_equals,
    _raw_integer_is,
    _raw_number_lexeme,
    _raw_number_zero,
    _raw_optional_bounded_integer,
    _raw_uint64,
    _validate_destination_minimum_compatibility,
)
from ._types import (
    EVM_ADDRESS_RE,
    EVM_SIGNATURE_RE,
    HEX_BYTES_RE,
    MAX_ORDER_SECONDS,
    MAX_ROUTER_CALLDATA_BYTES,
    REFUND_FEE_ALLOWANCE,
    LocalRuntime,
)


@dataclass(frozen=True, slots=True)
class _ParsedSourceQuote:
    raw: Mapping[str, object]
    root: _JsonNode
    minimum_intermediate_amount: str
    mode: Literal[2, 3]
    cancel_fee: int
    refund_fee: int
    submit_fee: int
    suggested_priority_fee: int | None


def _validate_raw_token(
    value: object,
    route: _LocalCapability,
    *,
    source: bool,
) -> None:
    if not isinstance(value, Mapping):
        _local_invalid()
    token = cast(Mapping[str, object], value)
    if source:
        address = route.source_token_address
        standard = _provider_standard(route.source_chain_id)
        chain_id = route.source_provider_chain_id
        wormhole_chain_id = route.source_wormhole_chain_id
        name = "USD Coin" if route.is_usdc else "EuroC"
        mint = (
            MAYAN_USDC_MINT
            if route.is_usdc and route.source_chain_id == ETHEREUM_CHAIN_ID
            else ("" if route.source_chain_id == ETHEREUM_CHAIN_ID else address)
        )
    else:
        address = route.destination_token_address
        standard = _provider_standard(route.destination_chain_id)
        chain_id = route.destination_provider_chain_id
        wormhole_chain_id = route.destination_wormhole_chain_id
        name = "USD Coin" if route.is_usdc else "EuroC"
        mint = (
            MAYAN_USDC_MINT
            if route.is_usdc and route.destination_chain_id == ETHEREUM_CHAIN_ID
            else ("" if route.destination_chain_id == ETHEREUM_CHAIN_ID else address)
        )
    if (
        not _raw_address_equals(token.get("contract"), address)
        or token.get("mint") != mint
        or not _raw_address_equals(token.get("realOriginContractAddress"), address)
        or token.get("name") != name
        or token.get("standard") != standard
        or not _raw_integer_is(token.get("chainId"), chain_id)
        or not _raw_integer_is(token.get("wChainId"), wormhole_chain_id)
        or not _raw_integer_is(token.get("realOriginChainId"), wormhole_chain_id)
        or not _raw_integer_is(token.get("decimals"), 6)
    ):
        _local_invalid()


def _check_deadline(quote: Mapping[str, object], runtime: LocalRuntime) -> None:
    """An order locks the tokens until its deadline, when nobody fills it."""
    left = _uint64(quote["deadline"], positive=True) - int(time.time())
    if left < runtime.minimum_quote_validity_seconds:
        _fail(BridgeErrorCode.QUOTE_EXPIRED)
    if left > MAX_ORDER_SECONDS:
        _local_invalid("deadline-too-far")


def _check_refund_fees(
    quote: Mapping[str, object], minimum_intermediate_amount: str, fees: int
) -> None:
    """A refund takes these fees out of the order.

    Beside 10 USDC, they may take no larger share of it than the caller agreed to lose when the
    order is filled.
    """
    amount_in = _uint64(quote["amountIn"], positive=True)
    agreed = max(amount_in - _uint64(quote["minimumAmountOut"], positive=True), 0)
    least_usdc = _uint64(minimum_intermediate_amount, positive=True)
    if (fees - REFUND_FEE_ALLOWANCE) * amount_in > least_usdc * agreed:
        _local_invalid("refund-fees-too-high")


def _parse_source_quote(quote: Mapping[str, object], route: _LocalCapability) -> _ParsedSourceQuote:
    root, raw = _local_json_object(cast(str, quote.get("rawSignedQuoteJson")))
    minimum_lexeme = _raw_number_lexeme(root, "minMiddleAmount")
    from_token_value = _node_value(root, "fromToken")
    to_token_value = _node_value(root, "toToken")
    if not isinstance(from_token_value, Mapping) or not isinstance(to_token_value, Mapping):
        _local_invalid()
    from_token = cast(Mapping[str, object], from_token_value)
    to_token = cast(Mapping[str, object], to_token_value)
    source_standard = _provider_standard(route.source_chain_id)
    signature = raw.get("signature")
    quote_signature = quote.get("providerSignature")
    source_swap_value = quote.get("sourceSwap")
    if not isinstance(source_swap_value, Mapping):
        _local_invalid()
    source_swap = cast(Mapping[str, object], source_swap_value)
    provider_minimum = source_swap.get("providerMinimumAmount")
    if (
        not isinstance(signature, str)
        or EVM_SIGNATURE_RE.fullmatch(signature) is None
        or not isinstance(quote_signature, str)
        or signature.lower() != quote_signature.lower()
        or not _raw_integer_is(raw.get("slippageBps"), cast(int, quote.get("slippageBps")))
        or provider_minimum != minimum_lexeme
    ):
        _local_invalid()
    _validate_raw_token(from_token, route, source=True)
    _validate_raw_token(to_token, route, source=False)
    if (
        raw.get("type") != "SWIFT"
        or raw.get("swiftVersion") != "V2"
        or raw.get("gasless") is not False
        or raw.get("onlyBridging") is not False
        or raw.get("swiftWrapAndLock", False) is not False
        or raw.get("fromChain") != route.source_name
        or raw.get("toChain") != route.destination_name
        or raw.get("effectiveAmountIn64") != quote.get("amountIn")
        or raw.get("expectedAmountOutBaseUnits") != quote.get("expectedAmountOut")
        or raw.get("minAmountOutBaseUnits") != quote.get("minimumAmountOut")
        or raw.get("minReceivedBaseUnits") != quote.get("minimumReceived")
        or raw.get("deadline64") != quote.get("deadline")
        or not isinstance(raw.get("quoteId"), str)
        or cast(str, raw.get("quoteId")).lower() != cast(str, quote.get("quoteId")).lower()
        or not _raw_integer_is(raw.get("swiftInputDecimals"), 6)
        or not _raw_address_equals(raw.get("swiftInputContract"), route.source_usdc_address)
        or raw.get("swiftInputContractStandard") != source_standard
        or not _raw_address_equals(raw.get("swiftMayanContract"), route.swift_contract)
        or not _raw_number_zero(raw.get("referrerBps"))
        or not _raw_number_zero(raw.get("protocolBps"))
        or not _raw_number_zero(raw.get("gasDrop"))
    ):
        _local_invalid()
    _validate_destination_minimum_compatibility(
        root, cast(str, quote["minimumAmountOut"])
    )
    mode_value = raw.get("swiftAuctionMode")
    if mode_value == 2:
        mode: Literal[2, 3] = 2
    elif mode_value == 3:
        mode = 3
    else:
        _local_invalid()
    expected_mode = 3 if route.is_usdc else 2
    if mode != expected_mode:
        _local_invalid()
    raw_router = raw.get("evmSwapRouterAddress", _MISSING)
    if route.is_usdc or route.source_chain_id == SOLANA_CHAIN_ID:
        if raw_router is not _MISSING and raw_router is not None:
            _local_invalid()
    else:
        expected_router = source_swap.get("routerAddress")
        if (
            not isinstance(raw_router, str)
            or EVM_ADDRESS_RE.fullmatch(raw_router) is None
            or not isinstance(expected_router, str)
            or raw_router.lower() != expected_router.lower()
            or source_swap.get("routerKind") != "provider-selected-evm"
        ):
            _local_invalid()
        raw_calldata = raw.get("evmSwapRouterCalldata")
        if raw_calldata is not None and (
            not isinstance(raw_calldata, str)
            or HEX_BYTES_RE.fullmatch(raw_calldata) is None
            or raw_calldata == "0x"
            or len(_hex_to_bytes(raw_calldata)) > MAX_ROUTER_CALLDATA_BYTES
        ):
            _local_invalid()
    if mode == 3 and (
        raw.get("expectedAmountOutBaseUnits") != raw.get("minAmountOutBaseUnits")
        or raw.get("minAmountOutBaseUnits") != raw.get("minReceivedBaseUnits")
    ):
        _local_invalid()
    if "memoHex" in raw:
        _local_invalid()
    forbidden = (
        "customPayload",
        "referrer",
        "referrerAddress",
        "swiftRefundAddress",
        "permit",
        "approval",
        "approvalBatch",
        "separateSwapTx",
        "jito",
        "extraInstructions",
    )
    for key in forbidden:
        value = raw.get(key)
        # Not ``value not in (None, False, "")``, because 0 is equal to ``False``.
        if value is not None and value is not False and value != "":
            _local_invalid()
    minimum_intermediate_amount = _exact_intermediate_amount(
        minimum_lexeme, route.is_usdc, cast(str, quote["amountIn"])
    )
    if not route.is_usdc:
        try:
            numeric = float(minimum_lexeme)
        except (ValueError, OverflowError):
            _local_invalid()
        if not math.isfinite(numeric) or numeric <= 0:
            _local_invalid()
    parsed = _ParsedSourceQuote(
        raw=raw,
        root=root,
        minimum_intermediate_amount=minimum_intermediate_amount,
        mode=mode,
        cancel_fee=_raw_uint64(raw, "cancelRelayerFee64"),
        refund_fee=_raw_uint64(raw, "refundRelayerFee64"),
        submit_fee=_raw_uint64(raw, "submitRelayerFee64"),
        suggested_priority_fee=_raw_optional_bounded_integer(
            raw, "suggestedPriorityFee", 100_000
        ),
    )
    # The wallet submits its own order, and the Swift program on Solana then allows no fee for it.
    if route.source_chain_id == SOLANA_CHAIN_ID and parsed.submit_fee != 0:
        _local_invalid()
    _check_refund_fees(quote, minimum_intermediate_amount, parsed.cancel_fee + parsed.refund_fee)
    return parsed


def _swift_random(quote_id: str, order_nonce: str) -> bytes:
    return _concat(_hex_to_bytes(quote_id), _hex_to_bytes(order_nonce))


def _order_preimage(
    quote: Mapping[str, object],
    route: _LocalCapability,
    swapper_address: str,
    destination_address: str,
    order_nonce: str,
    cancel_fee: int,
    refund_fee: int,
    mode: int,
) -> bytes:
    parts = (
        b"\x01",
        _native_address_bytes(swapper_address, route.source_chain_id),
        _write_uint16_be(route.source_wormhole_chain_id),
        _native_address_bytes(route.source_usdc_address, route.source_chain_id),
        _native_address_bytes(destination_address, route.destination_chain_id),
        _write_uint16_be(route.destination_wormhole_chain_id),
        _native_address_bytes(route.destination_token_address, route.destination_chain_id),
        _write_uint64_be(_uint64(quote["minimumAmountOut"], positive=True)),
        _write_uint64_be(0),
        _write_uint64_be(cancel_fee),
        _write_uint64_be(refund_fee),
        _write_uint64_be(_uint64(quote["deadline"], positive=True)),
        _zero32(),
        bytes((0, 0, mode)),
        _swift_random(cast(str, quote["quoteId"]), order_nonce),
        _zero32(),
    )
    result = _concat(*parts)
    if len(result) != 272:
        _local_invalid()
    return result


def _hash_order(
    quote: Mapping[str, object],
    route: _LocalCapability,
    swapper_address: str,
    destination_address: str,
    order_nonce: str,
    cancel_fee: int,
    refund_fee: int,
    mode: int,
) -> str:
    return "0x" + _keccak_hex(
        _order_preimage(
            quote,
            route,
            swapper_address,
            destination_address,
            order_nonce,
            cancel_fee,
            refund_fee,
            mode,
        )
    )


def _quote_binding_hash(
    route: _LocalCapability,
    quote: Mapping[str, object],
    raw_quote_sha256: str,
    order_nonce: str,
    swapper_address: str,
    destination_address: str,
) -> str:
    value = {
        "capabilityId": route.capability_id,
        "destinationAddress": destination_address,
        "destinationChainId": route.destination_chain_id,
        "destinationTokenDeploymentId": route.destination_token_deployment_id,
        "orderNonce": order_nonce,
        "quoteId": quote["quoteId"],
        "rawQuoteSha256": raw_quote_sha256,
        "sourceChainId": route.source_chain_id,
        "sourceTokenDeploymentId": route.source_token_deployment_id,
        "swapperAddress": swapper_address,
    }
    return _sha256_hex(_stable_json(value))


def _source_swap_hash_projection(source_swap: Mapping[str, object]) -> Mapping[str, object]:
    if source_swap.get("kind") == "none":
        return source_swap
    return {
        key: value
        for key, value in source_swap.items()
        if key != "rawProviderSourceSwapJson"
    }


def _plan_hash(binding: str, source_swap: Mapping[str, object]) -> str:
    return _sha256_hex(
        _stable_json(
            {
                "quoteBindingHash": binding,
                "sourceSwap": _source_swap_hash_projection(source_swap),
            }
        )
    )
