"""Which direction a request asks for, and whether the generated catalog has it."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final, Literal, cast

from .._bridge_capabilities_data import BRIDGE_CAPABILITIES_JSON
from ..token_catalog import get_token_deployment
from ._errors import BridgeErrorCode, _fail
from ._request import (
    BASE_DEPENDENCIES,
    DEFAULT_BUILDER_ENDPOINT,
    DEFAULT_EXPLORER_ENDPOINT,
    DIRECT_USDC_DEPENDENCIES,
    ETHEREUM_CHAIN_ID,
    ETHEREUM_EURC_ADDRESS,
    ETHEREUM_EURC_DEPLOYMENT_ID,
    ETHEREUM_EURC_FORWARDER_SELECTOR,
    ETHEREUM_FORWARDER,
    ETHEREUM_NAME,
    ETHEREUM_SWIFT_CONTRACT,
    ETHEREUM_USDC_ADDRESS,
    ETHEREUM_USDC_DEPLOYMENT_ID,
    ETHEREUM_USDC_FORWARDER_SELECTOR,
    MAYAN_USDC_MINT,
    SOLANA_CHAIN_ID,
    SOLANA_EURC_ADDRESS,
    SOLANA_EURC_DEPLOYMENT_ID,
    SOLANA_JUPITER_V6,
    SOLANA_NAME,
    SOLANA_SWIFT_PROGRAM,
    SOLANA_USDC_ADDRESS,
    SOLANA_USDC_DEPLOYMENT_ID,
    _exact_keys,
    _mapping,
    _normalize_positive_uint64,
    _normalize_slippage,
    _require_string,
    _strict_equal,
)


@dataclass(frozen=True, slots=True)
class _DirectionFacts:
    asset: Literal["eurc", "usdc"]
    bridge_capability_id: str
    source_chain_id: str
    destination_chain_id: str
    source_token_deployment_id: str
    destination_token_deployment_id: str
    source_token_address: str
    destination_token_address: str
    source_token_standard: str
    destination_token_standard: str
    source_provider_chain_id: int
    destination_provider_chain_id: int
    source_wormhole_chain_id: int
    destination_wormhole_chain_id: int
    source_name: str
    destination_name: str
    source_token_name: Literal["EuroC", "USD Coin"]
    destination_token_name: Literal["EuroC", "USD Coin"]
    source_token_mint: str
    destination_token_mint: str
    source_usdc_deployment_id: str
    source_usdc_address: str
    source_usdc_standard: str
    swift_contract: str
    forwarder_function_selector: str | None
    dependencies: tuple[str, ...]
    source_swap_required: bool


@dataclass(frozen=True, slots=True)
class _NormalizedRoute:
    request: dict[str, object]
    facts: _DirectionFacts
    capability: Mapping[str, object]


def _direction_facts(
    source_chain_id: str,
    destination_chain_id: str,
    source_token_deployment_id: str,
    destination_token_deployment_id: str,
) -> _DirectionFacts:
    if source_chain_id == ETHEREUM_CHAIN_ID and destination_chain_id == SOLANA_CHAIN_ID:
        is_eurc = (
            source_token_deployment_id == ETHEREUM_EURC_DEPLOYMENT_ID
            and destination_token_deployment_id == SOLANA_EURC_DEPLOYMENT_ID
        )
        is_usdc = (
            source_token_deployment_id == ETHEREUM_USDC_DEPLOYMENT_ID
            and destination_token_deployment_id == SOLANA_USDC_DEPLOYMENT_ID
        )
        if not is_eurc and not is_usdc:
            _fail(BridgeErrorCode.UNSUPPORTED_ROUTE)
        return _DirectionFacts(
            "eurc" if is_eurc else "usdc",
            (
                "bridge-mayan-swift-v2-eurc-eth-sol"
                if is_eurc
                else "bridge-mayan-swift-v2-usdc-eth-sol"
            ),
            source_chain_id,
            destination_chain_id,
            source_token_deployment_id,
            destination_token_deployment_id,
            ETHEREUM_EURC_ADDRESS if is_eurc else ETHEREUM_USDC_ADDRESS,
            SOLANA_EURC_ADDRESS if is_eurc else SOLANA_USDC_ADDRESS,
            "erc20",
            "spl-token",
            1,
            0,
            2,
            1,
            ETHEREUM_NAME,
            SOLANA_NAME,
            "EuroC" if is_eurc else "USD Coin",
            "EuroC" if is_eurc else "USD Coin",
            "" if is_eurc else MAYAN_USDC_MINT,
            SOLANA_EURC_ADDRESS if is_eurc else SOLANA_USDC_ADDRESS,
            ETHEREUM_USDC_DEPLOYMENT_ID,
            ETHEREUM_USDC_ADDRESS,
            "erc20",
            ETHEREUM_SWIFT_CONTRACT,
            ETHEREUM_EURC_FORWARDER_SELECTOR if is_eurc else ETHEREUM_USDC_FORWARDER_SELECTOR,
            tuple(BASE_DEPENDENCIES if is_eurc else DIRECT_USDC_DEPENDENCIES),
            is_eurc,
        )
    if source_chain_id == SOLANA_CHAIN_ID and destination_chain_id == ETHEREUM_CHAIN_ID:
        is_eurc = (
            source_token_deployment_id == SOLANA_EURC_DEPLOYMENT_ID
            and destination_token_deployment_id == ETHEREUM_EURC_DEPLOYMENT_ID
        )
        is_usdc = (
            source_token_deployment_id == SOLANA_USDC_DEPLOYMENT_ID
            and destination_token_deployment_id == ETHEREUM_USDC_DEPLOYMENT_ID
        )
        if not is_eurc and not is_usdc:
            _fail(BridgeErrorCode.UNSUPPORTED_ROUTE)
        return _DirectionFacts(
            "eurc" if is_eurc else "usdc",
            (
                "bridge-mayan-swift-v2-eurc-sol-eth"
                if is_eurc
                else "bridge-mayan-swift-v2-usdc-sol-eth"
            ),
            source_chain_id,
            destination_chain_id,
            source_token_deployment_id,
            destination_token_deployment_id,
            SOLANA_EURC_ADDRESS if is_eurc else SOLANA_USDC_ADDRESS,
            ETHEREUM_EURC_ADDRESS if is_eurc else ETHEREUM_USDC_ADDRESS,
            "spl-token",
            "erc20",
            0,
            1,
            1,
            2,
            SOLANA_NAME,
            ETHEREUM_NAME,
            "EuroC" if is_eurc else "USD Coin",
            "EuroC" if is_eurc else "USD Coin",
            SOLANA_EURC_ADDRESS if is_eurc else SOLANA_USDC_ADDRESS,
            "" if is_eurc else MAYAN_USDC_MINT,
            SOLANA_USDC_DEPLOYMENT_ID,
            SOLANA_USDC_ADDRESS,
            "spl-token",
            SOLANA_SWIFT_PROGRAM,
            None,
            tuple(
                [*BASE_DEPENDENCIES, "jupiter-v6-source-swap"]
                if is_eurc
                else DIRECT_USDC_DEPENDENCIES
            ),
            is_eurc,
        )
    _fail(BridgeErrorCode.UNSUPPORTED_ROUTE)


def _catalog_token_matches(
    deployment_id: str,
    chain_id: str,
    address: str,
    standard: str,
) -> bool:
    token = get_token_deployment(deployment_id)
    if token is None or token.status != "active" or token.address is None:
        return False
    address_matches = (
        token.address.lower() == address.lower()
        if chain_id == ETHEREUM_CHAIN_ID
        else token.address == address
    )
    return (
        token.deployment_id == deployment_id
        and token.chain_id == chain_id
        and address_matches
        and token.standard == standard
        and token.decimals == 6
    )


def _capability_records() -> tuple[Mapping[str, object], ...]:
    try:
        parsed = json.loads(BRIDGE_CAPABILITIES_JSON)
    except (TypeError, ValueError):
        return ()
    if not isinstance(parsed, list):
        return ()
    return tuple(
        cast(Mapping[str, object], entry) for entry in parsed if isinstance(entry, Mapping)
    )


_BRIDGE_CAPABILITIES: Final[tuple[Mapping[str, object], ...]] = _capability_records()


def _validate_capability(facts: _DirectionFacts) -> Mapping[str, object]:
    capability: Mapping[str, object] | None = None
    for entry in _BRIDGE_CAPABILITIES:
        if (
            entry.get("bridgeCapabilityId") == facts.bridge_capability_id
            and entry.get("sourceChainId") == facts.source_chain_id
            and entry.get("destinationChainId") == facts.destination_chain_id
            and entry.get("sourceTokenDeploymentId") == facts.source_token_deployment_id
            and entry.get("destinationTokenDeploymentId") == facts.destination_token_deployment_id
        ):
            capability = entry
            break
    if capability is None:
        _fail(BridgeErrorCode.UNSUPPORTED_ROUTE)
    expected: dict[str, object] = {
        "bridgeCapabilityId": facts.bridge_capability_id,
        "providerId": "mayan-swift-v2",
        "capabilityKind": "external-provider-dynamic",
        "sourceChainId": facts.source_chain_id,
        "destinationChainId": facts.destination_chain_id,
        "sourceTokenDeploymentId": facts.source_token_deployment_id,
        "destinationTokenDeploymentId": facts.destination_token_deployment_id,
        "sourceTokenAddress": facts.source_token_address,
        "destinationTokenAddress": facts.destination_token_address,
        "sourceTokenStandard": facts.source_token_standard,
        "destinationTokenStandard": facts.destination_token_standard,
        "sourceTokenDecimals": 6,
        "destinationTokenDecimals": 6,
        "sourceProviderChainName": facts.source_name,
        "destinationProviderChainName": facts.destination_name,
        "sourceProviderChainId": facts.source_provider_chain_id,
        "destinationProviderChainId": facts.destination_provider_chain_id,
        "sourceWormholeChainId": facts.source_wormhole_chain_id,
        "destinationWormholeChainId": facts.destination_wormhole_chain_id,
        "sourceUsdcDeploymentId": facts.source_usdc_deployment_id,
        "sourceUsdcAddress": facts.source_usdc_address,
        "sourceUsdcStandard": facts.source_usdc_standard,
        "sourceUsdcDecimals": 6,
        "swiftContract": facts.swift_contract,
        "forwarderAddress": (
            ETHEREUM_FORWARDER if facts.source_chain_id == ETHEREUM_CHAIN_ID else None
        ),
        "forwarderFunctionSelector": (
            facts.forwarder_function_selector
            if facts.source_chain_id == ETHEREUM_CHAIN_ID
            else None
        ),
        "jupiterProgramAddress": (
            SOLANA_JUPITER_V6
            if facts.source_chain_id == SOLANA_CHAIN_ID and facts.asset == "eurc"
            else None
        ),
        "builderEndpoint": DEFAULT_BUILDER_ENDPOINT,
        "explorerEndpoint": DEFAULT_EXPLORER_ENDPOINT,
        "dependencies": list(facts.dependencies),
        "status": "active",
    }
    if not _strict_equal(dict(capability), expected):
        _fail(BridgeErrorCode.UNSUPPORTED_ROUTE)
    return capability


def _validate_route(value: object) -> _NormalizedRoute:
    request = _mapping(value, BridgeErrorCode.INVALID_ARGUMENT)
    expected_keys = (
        "sourceChainId",
        "destinationChainId",
        "sourceTokenDeploymentId",
        "destinationTokenDeploymentId",
        "amountIn",
        "slippageBps",
    )
    _exact_keys(request, expected_keys, BridgeErrorCode.INVALID_ARGUMENT)
    source_chain_id = _require_string(request["sourceChainId"], BridgeErrorCode.INVALID_ARGUMENT)
    destination_chain_id = _require_string(
        request["destinationChainId"], BridgeErrorCode.INVALID_ARGUMENT
    )
    source_token_id = _require_string(
        request["sourceTokenDeploymentId"], BridgeErrorCode.INVALID_ARGUMENT
    )
    destination_token_id = _require_string(
        request["destinationTokenDeploymentId"], BridgeErrorCode.INVALID_ARGUMENT
    )
    amount_text, _ = _normalize_positive_uint64(
        request["amountIn"], BridgeErrorCode.INVALID_ARGUMENT
    )
    slippage = _normalize_slippage(request["slippageBps"], BridgeErrorCode.INVALID_ARGUMENT)
    facts = _direction_facts(
        source_chain_id,
        destination_chain_id,
        source_token_id,
        destination_token_id,
    )
    if (
        source_token_id != facts.source_token_deployment_id
        or destination_token_id != facts.destination_token_deployment_id
    ):
        _fail(BridgeErrorCode.UNSUPPORTED_ROUTE)
    if not (
        _catalog_token_matches(
            facts.source_token_deployment_id,
            facts.source_chain_id,
            facts.source_token_address,
            facts.source_token_standard,
        )
        and _catalog_token_matches(
            facts.destination_token_deployment_id,
            facts.destination_chain_id,
            facts.destination_token_address,
            facts.destination_token_standard,
        )
        and _catalog_token_matches(
            facts.source_usdc_deployment_id,
            facts.source_chain_id,
            facts.source_usdc_address,
            facts.source_usdc_standard,
        )
    ):
        _fail(BridgeErrorCode.UNSUPPORTED_ROUTE)
    capability = _validate_capability(facts)
    return _NormalizedRoute(
        {
            "sourceChainId": source_chain_id,
            "destinationChainId": destination_chain_id,
            "sourceTokenDeploymentId": source_token_id,
            "destinationTokenDeploymentId": destination_token_id,
            "amountIn": amount_text,
            "slippageBps": slippage,
        },
        facts,
        capability,
    )
