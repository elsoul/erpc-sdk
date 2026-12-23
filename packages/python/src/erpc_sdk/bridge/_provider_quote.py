"""Read one quote the way the provider sends it, and check it against the route."""

from __future__ import annotations

import math
import time
from collections.abc import Mapping
from typing import Literal

from ._capabilities import _DirectionFacts
from ._config import _NormalizedBridgeConfig
from ._errors import BridgeErrorCode, _fail
from ._request import (
    _EVM_ADDRESS_RE,
    _EVM_SIGNATURE_RE,
    _QUOTE_ID_RE,
    ETHEREUM_CHAIN_ID,
    MAX_RAW_QUOTE_BYTES,
    MAX_SAFE_INTEGER,
    SOLANA_JUPITER_V6,
    _normalize_canonical_uint64,
    _normalize_evm_address,
    _normalize_positive_uint64,
)
from ._strict_json import _MISSING, _JsonNode, _object_entry, _object_value
from ._types import MayanSwiftV2Quote


def _required_node(node: _JsonNode, key: str) -> _JsonNode:
    child = _object_entry(node, key)
    if child is None:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    return child


def _provider_string(node: _JsonNode, key: str, *, allow_empty: bool = False) -> str:
    value = _required_node(node, key).value
    if not isinstance(value, str) or (not allow_empty and not value):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    return value


def _provider_boolean(node: _JsonNode, key: str) -> bool:
    value = _required_node(node, key).value
    if not isinstance(value, bool):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    return value


def _provider_number(node: _JsonNode, key: str) -> int | float:
    value = _required_node(node, key).value
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not math.isfinite(float(value))
    ):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    return value


def _provider_integer(node: _JsonNode, key: str) -> int:
    value = _provider_number(node, key)
    if isinstance(value, float) and not value.is_integer():
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if isinstance(value, int) and abs(value) > MAX_SAFE_INTEGER:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if int(value) > MAX_SAFE_INTEGER or int(value) < -MAX_SAFE_INTEGER:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    return int(value)


def _provider_uint64(node: _JsonNode, key: str, *, positive: bool) -> tuple[str, int]:
    value = _required_node(node, key).value
    return (
        _normalize_positive_uint64(value, BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
        if positive
        else _normalize_canonical_uint64(value, BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    )


def _provider_address_matches(value: object, expected: str) -> bool:
    if not isinstance(value, str):
        return False
    if _EVM_ADDRESS_RE.fullmatch(value) is not None:
        return value.lower() == expected.lower()
    return value == expected


def _provider_address(node: _JsonNode, key: str, expected: str) -> str:
    value = _provider_string(node, key)
    if not _provider_address_matches(value, expected):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    return value.lower() if _EVM_ADDRESS_RE.fullmatch(value) is not None else value


def _provider_token(
    node: _JsonNode,
    *,
    address: str,
    standard: str,
    chain_id: int,
    wormhole_chain_id: int,
    mint: str,
    name: Literal["EuroC", "USD Coin"],
) -> None:
    if node.object_entries is None:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if not _provider_address_matches(_provider_string(node, "contract"), address):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_string(node, "mint", allow_empty=True) != mint:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if not _provider_address_matches(_provider_string(node, "realOriginContractAddress"), address):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_string(node, "name") != name:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_string(node, "standard") != standard:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_integer(node, "chainId") != chain_id:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_integer(node, "wChainId") != wormhole_chain_id:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_integer(node, "realOriginChainId") != wormhole_chain_id:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_integer(node, "decimals") != 6:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)


def _ensure_quote_deadline(deadline: int, margin: int) -> None:
    now = int(time.time())
    if deadline < now + margin:
        _fail(BridgeErrorCode.QUOTE_EXPIRED)


def _validate_provider_quote(
    node: _JsonNode,
    text: str,
    request: Mapping[str, object],
    facts: _DirectionFacts,
    config: _NormalizedBridgeConfig,
) -> MayanSwiftV2Quote:
    if node.object_entries is None or not isinstance(node.value, Mapping):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    raw = text[node.start : node.end]
    if len(raw.encode("utf-8")) > MAX_RAW_QUOTE_BYTES:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_string(node, "type") != "SWIFT":
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_string(node, "swiftVersion") != "V2":
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_boolean(node, "gasless"):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_string(node, "fromChain") != facts.source_name:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_string(node, "toChain") != facts.destination_name:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_integer(node, "slippageBps") != request["slippageBps"]:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_boolean(node, "onlyBridging"):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    effective_amount, _ = _provider_uint64(node, "effectiveAmountIn64", positive=True)
    if effective_amount != request["amountIn"]:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    expected_amount, expected_value = _provider_uint64(
        node, "expectedAmountOutBaseUnits", positive=True
    )
    minimum_amount, minimum_value = _provider_uint64(
        node, "minAmountOutBaseUnits", positive=True
    )
    minimum_received, minimum_received_value = _provider_uint64(
        node, "minReceivedBaseUnits", positive=True
    )
    if minimum_value > expected_value or minimum_received_value > minimum_value:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    deadline, deadline_value = _provider_uint64(node, "deadline64", positive=True)
    _ensure_quote_deadline(deadline_value, config.minimum_quote_validity_seconds)

    source_token = _required_node(node, "fromToken")
    destination_token = _required_node(node, "toToken")
    _provider_token(
        source_token,
        address=facts.source_token_address,
        standard="erc20" if facts.source_chain_id == ETHEREUM_CHAIN_ID else "spl",
        chain_id=facts.source_provider_chain_id,
        wormhole_chain_id=facts.source_wormhole_chain_id,
        mint=facts.source_token_mint,
        name=facts.source_token_name,
    )
    _provider_token(
        destination_token,
        address=facts.destination_token_address,
        standard="erc20" if facts.destination_chain_id == ETHEREUM_CHAIN_ID else "spl",
        chain_id=facts.destination_provider_chain_id,
        wormhole_chain_id=facts.destination_wormhole_chain_id,
        mint=facts.destination_token_mint,
        name=facts.destination_token_name,
    )
    source_provider_standard = "erc20" if facts.source_chain_id == ETHEREUM_CHAIN_ID else "spl"
    if (
        _provider_address(node, "swiftInputContract", facts.source_usdc_address)
        != facts.source_usdc_address
    ):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_string(node, "swiftInputContractStandard") != source_provider_standard:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_integer(node, "swiftInputDecimals") != 6:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    if _provider_address(node, "swiftMayanContract", facts.swift_contract) != facts.swift_contract:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)

    middle_node = _required_node(node, "minMiddleAmount")
    if (
        middle_node.raw_number is None
        or isinstance(middle_node.value, bool)
        or not isinstance(middle_node.value, (int, float))
        or not math.isfinite(float(middle_node.value))
        or float(middle_node.value) <= 0
    ):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)

    if facts.asset == "usdc":
        evm_router = _object_value(node, "evmSwapRouterAddress")
        if evm_router is not _MISSING and evm_router is not None:
            _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
        router_address = None
        router_kind = None
    elif facts.source_chain_id == ETHEREUM_CHAIN_ID:
        router_address = _normalize_evm_address(
            _provider_string(node, "evmSwapRouterAddress"),
            BridgeErrorCode.PROVIDER_INVALID_RESPONSE,
        )
        router_kind = "provider-selected-evm"
    else:
        router_address = SOLANA_JUPITER_V6
        router_kind = "jupiter-v6"
        evm_router = _object_value(node, "evmSwapRouterAddress")
        if evm_router is not _MISSING and evm_router is not None:
            _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)

    quote_id = _provider_string(node, "quoteId")
    if _QUOTE_ID_RE.fullmatch(quote_id) is None:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    signature = _provider_string(node, "signature")
    if _EVM_SIGNATURE_RE.fullmatch(signature) is None:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)

    dependencies = list(facts.dependencies)
    quote: MayanSwiftV2Quote = {
        "quoteKind": "mayan-swift-v2",
        "providerId": "mayan-swift-v2",
        "sourceChainId": facts.source_chain_id,
        "destinationChainId": facts.destination_chain_id,
        "sourceTokenDeploymentId": facts.source_token_deployment_id,
        "destinationTokenDeploymentId": facts.destination_token_deployment_id,
        "amountIn": effective_amount,
        "expectedAmountOut": expected_amount,
        "minimumAmountOut": minimum_amount,
        "minimumReceived": minimum_received,
        "deadline": deadline,
        "slippageBps": request["slippageBps"],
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
            "intermediateTokenStandard": source_provider_standard,
            "intermediateTokenDecimals": 6,
            "providerMinimumAmount": middle_node.raw_number,
            "routerKind": router_kind,
            "routerAddress": router_address,
        },
        "dependencies": dependencies,
        "quoteVerification": "provider-signed-not-locally-verified",
        "rawSignedQuoteJson": raw,
    }
    return quote
