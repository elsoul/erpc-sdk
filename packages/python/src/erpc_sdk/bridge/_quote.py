"""The quote the caller gets, and the check of a quote the caller hands back."""

from __future__ import annotations

import copy
from collections.abc import Mapping
from typing import Final

from ._capabilities import _direction_facts, _DirectionFacts
from ._config import _NormalizedBridgeConfig
from ._errors import BridgeError, BridgeErrorCode, _fail
from ._provider_quote import _ensure_quote_deadline, _required_node, _validate_provider_quote
from ._request import (
    _EVM_ADDRESS_RE,
    _EVM_SIGNATURE_RE,
    _QUOTE_ID_RE,
    ETHEREUM_CHAIN_ID,
    MAX_QUOTES,
    MAX_RAW_QUOTE_BYTES,
    SOLANA_JUPITER_V6,
    _exact_keys,
    _mapping,
    _normalize_positive_uint64,
    _normalize_slippage,
    _require_string,
    _strict_equal,
)
from ._strict_json import _JsonNode, _object_value
from ._types import MayanSwiftV2Quote

_QUOTE_KEYS: Final[tuple[str, ...]] = (
    "quoteKind",
    "providerId",
    "sourceChainId",
    "destinationChainId",
    "sourceTokenDeploymentId",
    "destinationTokenDeploymentId",
    "amountIn",
    "expectedAmountOut",
    "minimumAmountOut",
    "minimumReceived",
    "deadline",
    "slippageBps",
    "quoteId",
    "providerSignature",
    "sourceSwap",
    "dependencies",
    "quoteVerification",
    "rawSignedQuoteJson",
)
_SOURCE_SWAP_KEYS: Final[tuple[str, ...]] = (
    "required",
    "inputTokenDeploymentId",
    "intermediateTokenDeploymentId",
    "intermediateTokenAddress",
    "intermediateTokenStandard",
    "intermediateTokenDecimals",
    "providerMinimumAmount",
    "routerKind",
    "routerAddress",
)


def _validate_normalized_quote_shape(value: object, code: BridgeErrorCode) -> MayanSwiftV2Quote:
    quote = _mapping(value, code)
    _exact_keys(quote, _QUOTE_KEYS, code)
    if quote["quoteKind"] != "mayan-swift-v2" or quote["providerId"] != "mayan-swift-v2":
        _fail(code)
    source_chain = _require_string(quote["sourceChainId"], code)
    destination_chain = _require_string(quote["destinationChainId"], code)
    source_token_deployment_id = _require_string(
        quote["sourceTokenDeploymentId"], code
    )
    destination_token_deployment_id = _require_string(
        quote["destinationTokenDeploymentId"], code
    )
    try:
        facts = _direction_facts(
            source_chain,
            destination_chain,
            source_token_deployment_id,
            destination_token_deployment_id,
        )
    except BridgeError as error:
        if error.code == BridgeErrorCode.UNSUPPORTED_ROUTE:
            _fail(code)
        raise
    if (
        source_token_deployment_id != facts.source_token_deployment_id
        or destination_token_deployment_id != facts.destination_token_deployment_id
    ):
        _fail(code)
    amount, amount_value = _normalize_positive_uint64(quote["amountIn"], code)
    expected_amount, expected_value = _normalize_positive_uint64(quote["expectedAmountOut"], code)
    minimum_amount, minimum_value = _normalize_positive_uint64(quote["minimumAmountOut"], code)
    minimum_received, minimum_received_value = _normalize_positive_uint64(
        quote["minimumReceived"], code
    )
    if minimum_value > expected_value or minimum_received_value > minimum_value:
        _fail(code)
    deadline, _ = _normalize_positive_uint64(quote["deadline"], code)
    slippage = _normalize_slippage(quote["slippageBps"], code)
    if quote["quoteVerification"] != "provider-signed-not-locally-verified":
        _fail(code)
    quote_id = _require_string(quote["quoteId"], code)
    if _QUOTE_ID_RE.fullmatch(quote_id) is None:
        _fail(code)
    signature = _require_string(quote["providerSignature"], code)
    if _EVM_SIGNATURE_RE.fullmatch(signature) is None:
        _fail(code)
    source_swap = _mapping(quote["sourceSwap"], code)
    _exact_keys(source_swap, _SOURCE_SWAP_KEYS, code)
    if source_swap["required"] is not facts.source_swap_required:
        _fail(code)
    if (
        source_swap["inputTokenDeploymentId"]
        != (
            facts.source_token_deployment_id
            if facts.asset == "eurc"
            else facts.source_usdc_deployment_id
        )
        or source_swap["intermediateTokenDeploymentId"] != facts.source_usdc_deployment_id
        or source_swap["intermediateTokenAddress"] != facts.source_usdc_address
        or source_swap["intermediateTokenStandard"]
        != ("erc20" if facts.source_chain_id == ETHEREUM_CHAIN_ID else "spl")
        or source_swap["intermediateTokenDecimals"] != 6
    ):
        _fail(code)
    provider_minimum = source_swap["providerMinimumAmount"]
    if not isinstance(provider_minimum, str) or not provider_minimum:
        _fail(code)
    if facts.asset == "usdc":
        if source_swap["routerKind"] is not None or source_swap["routerAddress"] is not None:
            _fail(code)
        normalized_router = None
        router_kind = None
    elif facts.source_chain_id == ETHEREUM_CHAIN_ID:
        router_address = source_swap["routerAddress"]
        if (
            source_swap["routerKind"] != "provider-selected-evm"
            or not isinstance(router_address, str)
            or _EVM_ADDRESS_RE.fullmatch(router_address) is None
            or router_address.lower() == "0x" + "0" * 40
        ):
            _fail(code)
        normalized_router = router_address.lower()
        router_kind = "provider-selected-evm"
    else:
        if (
            source_swap["routerKind"] != "jupiter-v6"
            or source_swap["routerAddress"] != SOLANA_JUPITER_V6
        ):
            _fail(code)
        normalized_router = SOLANA_JUPITER_V6
        router_kind = "jupiter-v6"
    dependencies = list(facts.dependencies)
    if not _strict_equal(quote["dependencies"], dependencies):
        _fail(code)
    raw = _require_string(quote["rawSignedQuoteJson"], code)
    if len(raw.encode("utf-8")) > MAX_RAW_QUOTE_BYTES:
        _fail(code)
    normalized: MayanSwiftV2Quote = {
        "quoteKind": "mayan-swift-v2",
        "providerId": "mayan-swift-v2",
        "sourceChainId": source_chain,
        "destinationChainId": destination_chain,
        "sourceTokenDeploymentId": facts.source_token_deployment_id,
        "destinationTokenDeploymentId": facts.destination_token_deployment_id,
        "amountIn": amount,
        "expectedAmountOut": expected_amount,
        "minimumAmountOut": minimum_amount,
        "minimumReceived": minimum_received,
        "deadline": deadline,
        "slippageBps": slippage,
        "quoteId": quote_id.lower(),
        "providerSignature": signature.lower(),
        "sourceSwap": {
            "required": facts.source_swap_required,
            "inputTokenDeploymentId": (
                facts.source_token_deployment_id
                if facts.asset == "eurc"
                else facts.source_usdc_deployment_id
            ),
            "intermediateTokenDeploymentId": facts.source_usdc_deployment_id,
            "intermediateTokenAddress": facts.source_usdc_address,
            "intermediateTokenStandard": (
                "erc20" if facts.source_chain_id == ETHEREUM_CHAIN_ID else "spl"
            ),
            "intermediateTokenDecimals": 6,
            "providerMinimumAmount": provider_minimum,
            "routerKind": router_kind,
            "routerAddress": normalized_router,
        },
        "dependencies": dependencies,
        "quoteVerification": "provider-signed-not-locally-verified",
        "rawSignedQuoteJson": raw,
    }
    return normalized


def _quote_from_response(
    root: _JsonNode,
    text: str,
    request: Mapping[str, object],
    facts: _DirectionFacts,
    config: _NormalizedBridgeConfig,
) -> list[MayanSwiftV2Quote]:
    if root.object_entries is None or not isinstance(root.value, Mapping):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _object_value(root, "success") is not True:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    quotes_node = _required_node(root, "quotes")
    if quotes_node.array_items is None or len(quotes_node.array_items) > MAX_QUOTES:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    selected: list[MayanSwiftV2Quote] = []
    for quote_node in quotes_node.array_items:
        if quote_node.object_entries is None or not isinstance(quote_node.value, Mapping):
            continue
        if (
            quote_node.value.get("type") != "SWIFT"
            or quote_node.value.get("swiftVersion") != "V2"
            or quote_node.value.get("gasless") is not False
        ):
            continue
        selected.append(_validate_provider_quote(quote_node, text, request, facts, config))
    if not selected:
        _fail(BridgeErrorCode.QUOTE_UNAVAILABLE)
    for quote in selected:
        _, deadline = _normalize_positive_uint64(
            quote["deadline"], BridgeErrorCode.PROVIDER_INVALID_RESPONSE
        )
        _ensure_quote_deadline(deadline, config.minimum_quote_validity_seconds)
    return copy.deepcopy(selected)
