"""Check a hosted build: the addresses it was asked for, and the transaction it returned."""

from __future__ import annotations

import copy
import math
import re
from collections.abc import Mapping

from ._capabilities import _DirectionFacts, _NormalizedRoute, _validate_route
from ._config import _NormalizedBridgeConfig
from ._errors import BridgeError, BridgeErrorCode, _fail
from ._provider_quote import (
    _provider_address_matches,
    _provider_boolean,
    _provider_integer,
    _provider_string,
    _required_node,
    _validate_provider_quote,
)
from ._quote import _validate_normalized_quote_shape
from ._request import (
    _EVM_ADDRESS_RE,
    _HEX_BYTES_RE,
    ETHEREUM_CHAIN_ID,
    ETHEREUM_FORWARDER,
    SOLANA_CHAIN_ID,
    _normalize_evm_address,
    _require_string,
    _strict_equal,
)
from ._strict_json import _MISSING, _JsonNode, _object_value, _parse_provider_response
from ._types import MayanSwiftV2Allowance, MayanSwiftV2Build, MayanSwiftV2Quote
from ._wire import _base58_decode, _is_canonical_solana_address, _validate_solana_transaction


def _normalize_chain_address(value: object, chain_id: str, code: BridgeErrorCode) -> str:
    if chain_id == ETHEREUM_CHAIN_ID:
        return _normalize_evm_address(value, code)
    _base58_decode(value, 32, code)
    return _require_string(value, code)


def _reject_address_from_other_chain(value: object, expected_chain_id: str) -> None:
    is_evm = (
        isinstance(value, str)
        and _EVM_ADDRESS_RE.fullmatch(value) is not None
        and value.lower() != "0x" + "0" * 40
    )
    is_solana = _is_canonical_solana_address(value)
    if (expected_chain_id == ETHEREUM_CHAIN_ID and is_solana) or (
        expected_chain_id == SOLANA_CHAIN_ID and is_evm
    ):
        _fail(BridgeErrorCode.QUOTE_MISMATCH)


def _normalize_destination_address(value: object, destination_chain_id: str) -> str:
    return _normalize_chain_address(value, destination_chain_id, BridgeErrorCode.INVALID_ARGUMENT)


def _build_route_from_quote(quote: MayanSwiftV2Quote) -> tuple[_NormalizedRoute, MayanSwiftV2Quote]:
    normalized = _validate_normalized_quote_shape(quote, BridgeErrorCode.QUOTE_MISMATCH)
    if not _strict_equal(quote, normalized):
        _fail(BridgeErrorCode.QUOTE_MISMATCH)
    route = _validate_route(
        {
            "sourceChainId": normalized["sourceChainId"],
            "destinationChainId": normalized["destinationChainId"],
            "sourceTokenDeploymentId": normalized["sourceTokenDeploymentId"],
            "destinationTokenDeploymentId": normalized["destinationTokenDeploymentId"],
            "amountIn": normalized["amountIn"],
            "slippageBps": normalized["slippageBps"],
        }
    )
    return route, normalized


def _validate_raw_quote_for_build(
    quote: MayanSwiftV2Quote,
    route: _NormalizedRoute,
    config: _NormalizedBridgeConfig,
) -> MayanSwiftV2Quote:
    try:
        root = _parse_provider_response(quote["rawSignedQuoteJson"])
    except BridgeError as error:
        if error.code == BridgeErrorCode.QUOTE_EXPIRED:
            raise
        _fail(BridgeErrorCode.QUOTE_MISMATCH)
    text = quote["rawSignedQuoteJson"]
    if root.object_entries is None or root.start != 0 or root.end != len(text):
        _fail(BridgeErrorCode.QUOTE_MISMATCH)
    try:
        rebuilt = _validate_provider_quote(root, text, route.request, route.facts, config)
    except BridgeError as error:
        if error.code == BridgeErrorCode.QUOTE_EXPIRED:
            raise
        _fail(BridgeErrorCode.QUOTE_MISMATCH)
    if not _strict_equal(rebuilt, quote):
        _fail(BridgeErrorCode.QUOTE_MISMATCH)
    return copy.deepcopy(quote)


def _numeric_zero(value: object) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, (int, float)):
        return math.isfinite(float(value)) and value == 0
    return isinstance(value, str) and (
        value == "0"
        or re.fullmatch(r"0x0+", value, re.IGNORECASE) is not None
    )


def _validate_evm_build_result(
    node: _JsonNode,
    swapper_address: str,
    facts: _DirectionFacts,
) -> dict[str, object]:
    if _provider_string(node, "chainCategory") != "evm":
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_string(node, "quoteType") != "SWIFT":
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_boolean(node, "gasless"):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    transaction = _required_node(node, "transaction")
    if transaction.object_entries is None or not isinstance(transaction.value, Mapping):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    to = _provider_string(transaction, "to")
    if not _provider_address_matches(to, ETHEREUM_FORWARDER):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_integer(transaction, "chainId") != 1:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if not _numeric_zero(_object_value(transaction, "value")):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    data = _provider_string(transaction, "data").lower()
    selector = facts.forwarder_function_selector
    if selector is None:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    minimum_words = 10 if facts.asset == "usdc" else 13
    if (
        _HEX_BYTES_RE.fullmatch(data) is None
        or len(data) % 2 != 0
        or not data.startswith(selector)
        or len(data) < 2 + 8 + minimum_words * 64
    ):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    return {
        "kind": "evm-unsigned-transaction",
        "chainId": ETHEREUM_CHAIN_ID,
        "from": swapper_address,
        "to": ETHEREUM_FORWARDER,
        "data": data,
        "value": "0",
    }


def _validate_solana_build_result(node: _JsonNode, swapper_address: str) -> dict[str, object]:
    if _provider_string(node, "chainCategory") != "svm":
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_string(node, "quoteType") != "SWIFT":
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    gasless = _object_value(node, "gasless")
    if gasless is not _MISSING and gasless is not False:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    encoded = _validate_solana_transaction(
        _required_node(node, "transaction").value,
        swapper_address,
    )
    return {
        "kind": "solana-v0-unsigned-transaction",
        "chainId": SOLANA_CHAIN_ID,
        "feePayer": swapper_address,
        "transactionBase64": encoded,
    }


def _validate_build_response(
    root: _JsonNode,
    raw_text: str,
    quote: MayanSwiftV2Quote,
    facts: _DirectionFacts,
    swapper_address: str,
) -> MayanSwiftV2Build:
    if root.object_entries is None or _object_value(root, "success") is not True:
        _fail(BridgeErrorCode.BUILD_INVALID)
    wrapper = _required_node(root, "transaction")
    if wrapper.object_entries is None or not isinstance(wrapper.value, Mapping):
        _fail(BridgeErrorCode.BUILD_INVALID)
    signers = _object_value(wrapper, "signers")
    if signers is not _MISSING and signers is not None and (
        not isinstance(signers, list) or len(signers) != 0
    ):
        _fail(BridgeErrorCode.BUILD_INVALID)
    swap_message = _object_value(wrapper, "swapMessageV0Params")
    if swap_message is not _MISSING and swap_message is not None:
        _fail(BridgeErrorCode.BUILD_INVALID)
    try:
        transaction = (
            _validate_evm_build_result(wrapper, swapper_address, facts)
            if facts.source_chain_id == ETHEREUM_CHAIN_ID
            else _validate_solana_build_result(wrapper, swapper_address)
        )
    except BridgeError as error:
        if error.code == BridgeErrorCode.BUILD_INVALID:
            raise
        _fail(BridgeErrorCode.BUILD_INVALID)
    allowance: MayanSwiftV2Allowance | None
    if facts.source_chain_id == ETHEREUM_CHAIN_ID:
        allowance = {
            "tokenDeploymentId": facts.source_token_deployment_id,
            "tokenAddress": facts.source_token_address,
            "owner": swapper_address,
            "spender": ETHEREUM_FORWARDER,
            "requiredAmount": quote["amountIn"],
        }
    else:
        allowance = None
    return {
        "buildKind": "mayan-swift-v2-unsigned",
        "providerId": "mayan-swift-v2",
        "quote": copy.deepcopy(quote),
        "sourceChainId": quote["sourceChainId"],
        "destinationChainId": quote["destinationChainId"],
        "transaction": transaction,
        "allowance": allowance,
        "validation": {
            "level": "structural",
            "quoteSignatureLocallyVerified": False,
            "transactionSemanticsLocallyVerified": False,
            "settlementLocallyVerified": False,
        },
        "rawProviderBuildJson": raw_text,
    }
