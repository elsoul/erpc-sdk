"""Which pools can be quoted, and which of them can be executed."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Final, Literal, NamedTuple, cast

from .._swap_execution_capabilities_data import (
    SWAP_EXECUTION_CAPABILITIES_JSON,
    SWAP_EXECUTION_FUNCTION_SELECTOR,
    SWAP_EXECUTION_FUNCTION_SIGNATURE,
)
from .._token_catalog_data import TokenDeployment
from ..dex_catalog import NATIVE_WRAP_DEFINITIONS, DexDeployment, PoolDefinition
from ..token_catalog import get_token_deployment
from ._abi import _EVM_ADDRESS, _HEX_BYTES
from ._errors import SwapExecutionErrorCode, _execution_fail
from ._types import _NormalizedRequest


class _SupportedQuoteCapability(NamedTuple):
    """One reviewed pool/token tuple allowed to reach the quote RPC path."""

    chain_id: str
    dex_deployment_id: str
    factory_address: str
    pool_definition_id: str
    pool_address: str
    token0_deployment_id: str
    token0_address: str
    token0_decimals: int
    token0_standard: Literal["erc20"]
    token1_deployment_id: str
    token1_address: str
    token1_decimals: int
    token1_standard: Literal["erc20"]
    adapter_kind: Literal["evm-constant-product-v2"]
    fee_numerator: str
    fee_denominator: str


SUPPORTED_QUOTE_ADAPTER: Final = "evm-constant-product-v2"

# Quote eligibility is a handwritten review boundary. Catalog growth may add
# lookup, monitoring, or ranking records without granting them RPC quote
# access.
_SUPPORTED_QUOTE_CAPABILITIES: Final[tuple[_SupportedQuoteCapability, ...]] = (
    _SupportedQuoteCapability(
        chain_id="eip155:1",
        dex_deployment_id="dex-deployment-0001",
        factory_address="0x5c69bee701ef814a2b6a3edd4b1652cb9cc5aa6f",
        pool_definition_id="pool-0001",
        pool_address="0xb4e16d0168e52d35cacd2c6185b44281ec28c9dc",
        token0_deployment_id="deployment-0008",
        token0_address="0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        token0_decimals=6,
        token0_standard="erc20",
        token1_deployment_id="deployment-0002",
        token1_address="0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        token1_decimals=18,
        token1_standard="erc20",
        adapter_kind="evm-constant-product-v2",
        fee_numerator="3",
        fee_denominator="1000",
    ),
    _SupportedQuoteCapability(
        chain_id="eip155:43114",
        dex_deployment_id="dex-deployment-0002",
        factory_address="0x9ad6c38be94206ca50bb0d90783181662f0cfa10",
        pool_definition_id="pool-0002",
        pool_address="0xf4003f4efbe8691b60249e6afbd307abe7758adb",
        token0_deployment_id="deployment-0004",
        token0_address="0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7",
        token0_decimals=18,
        token0_standard="erc20",
        token1_deployment_id="deployment-0009",
        token1_address="0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e",
        token1_decimals=6,
        token1_standard="erc20",
        adapter_kind="evm-constant-product-v2",
        fee_numerator="3",
        fee_denominator="1000",
    ),
)
_EXECUTION_CAPABILITIES: Final[tuple[Mapping[str, object], ...]] = tuple(
    cast(
        Mapping[str, object],
        row,
    )
    for row in cast(list[object], json.loads(SWAP_EXECUTION_CAPABILITIES_JSON))
    if isinstance(row, Mapping)
)


def _matches_supported_quote_capability(
    pool: PoolDefinition,
    dex: DexDeployment,
    input_token: TokenDeployment,
    output_token: TokenDeployment,
) -> bool:
    """Return whether the selected records equal a reviewed quote tuple."""

    capability = next(
        (
            entry
            for entry in _SUPPORTED_QUOTE_CAPABILITIES
            if entry.pool_definition_id == pool.pool_definition_id
        ),
        None,
    )
    if capability is None:
        return False
    if (
        input_token.representation_kind == "unclassified"
        or output_token.representation_kind == "unclassified"
    ):
        return False

    def matches_token(
        token: TokenDeployment,
        deployment_id: str,
        address: str,
        decimals: int,
        standard: Literal["erc20"],
    ) -> bool:
        return (
            token.chain_id == capability.chain_id
            and token.deployment_id == deployment_id
            and token.address == address
            and token.decimals == decimals
            and token.standard == standard
        )

    matches_input = matches_token(
        input_token,
        capability.token0_deployment_id,
        capability.token0_address,
        capability.token0_decimals,
        capability.token0_standard,
    ) or matches_token(
        input_token,
        capability.token1_deployment_id,
        capability.token1_address,
        capability.token1_decimals,
        capability.token1_standard,
    )
    matches_output = matches_token(
        output_token,
        capability.token0_deployment_id,
        capability.token0_address,
        capability.token0_decimals,
        capability.token0_standard,
    ) or matches_token(
        output_token,
        capability.token1_deployment_id,
        capability.token1_address,
        capability.token1_decimals,
        capability.token1_standard,
    )

    return (
        pool.chain_id == capability.chain_id
        and pool.dex_deployment_id == capability.dex_deployment_id
        and pool.address == capability.pool_address
        and pool.token0_deployment_id == capability.token0_deployment_id
        and pool.token1_deployment_id == capability.token1_deployment_id
        and pool.adapter.kind == capability.adapter_kind
        and pool.adapter.fee_numerator == capability.fee_numerator
        and pool.adapter.fee_denominator == capability.fee_denominator
        and dex.dex_deployment_id == capability.dex_deployment_id
        and dex.chain_id == capability.chain_id
        and dex.program_address == capability.factory_address
        and dex.adapter_kind == capability.adapter_kind
        and matches_input
        and matches_output
    )


def _matches_execution_token(
    token: TokenDeployment | None,
    deployment_id: object,
    address: object,
    standard: object,
    chain_id: object,
) -> bool:
    return (
        token is not None
        and isinstance(deployment_id, str)
        and isinstance(address, str)
        and isinstance(standard, str)
        and isinstance(chain_id, str)
        and token.deployment_id == deployment_id
        and token.chain_id == chain_id
        and token.address == address
        and token.standard == standard == "erc20"
        and token.status == "active"
    )


def _is_execution_address(value: object) -> bool:
    return (
        isinstance(value, str)
        and _EVM_ADDRESS.fullmatch(value) is not None
        and value.lower() != "0x" + "0" * 40
    )


def _is_execution_selector(value: object) -> bool:
    return isinstance(value, str) and _HEX_BYTES.fullmatch(value) is not None and len(value) == 10


def _execution_capability_for(
    normalized: _NormalizedRequest,
) -> Mapping[str, object]:
    capability = next(
        (
            entry
            for entry in _EXECUTION_CAPABILITIES
            if entry.get("poolDefinitionId") == normalized.pool_definition_id
        ),
        None,
    )
    if capability is None or capability.get("status") != "active":
        _execution_fail(SwapExecutionErrorCode.UNSUPPORTED_EXECUTION)

    chain_id = capability.get("chainId")
    dex_id = capability.get("dexDeploymentId")
    token0_id = capability.get("token0DeploymentId")
    token1_id = capability.get("token1DeploymentId")
    wrapped_id = capability.get("wrappedNativeTokenDeploymentId")
    token0 = get_token_deployment(token0_id)
    token1 = get_token_deployment(token1_id)
    wrapped = get_token_deployment(wrapped_id)
    native_wrap = next(
        (
            definition
            for definition in NATIVE_WRAP_DEFINITIONS
            if definition.chain_id == chain_id
            and definition.wrapped_token_deployment_id == wrapped_id
        ),
        None,
    )

    input_matches = _matches_execution_token(
        normalized.input_token,
        token0_id,
        capability.get("token0Address"),
        capability.get("token0Standard"),
        chain_id,
    ) or _matches_execution_token(
        normalized.input_token,
        token1_id,
        capability.get("token1Address"),
        capability.get("token1Standard"),
        chain_id,
    )
    output_matches = _matches_execution_token(
        normalized.output_token,
        token0_id,
        capability.get("token0Address"),
        capability.get("token0Standard"),
        chain_id,
    ) or _matches_execution_token(
        normalized.output_token,
        token1_id,
        capability.get("token1Address"),
        capability.get("token1Standard"),
        chain_id,
    )

    matches = (
        chain_id == normalized.pool.chain_id
        and dex_id == normalized.pool.dex_deployment_id
        and isinstance(capability.get("swapExecutionCapabilityId"), str)
        and _is_execution_address(capability.get("factoryAddress"))
        and _is_execution_address(capability.get("routerAddress"))
        and _is_execution_address(capability.get("wrappedNativeTokenAddress"))
        and _is_execution_selector(capability.get("wrappedNativeFunctionSelector"))
        and capability.get("adapterKind") == SUPPORTED_QUOTE_ADAPTER
        and capability.get("functionKind") == "exact-input-erc20-to-erc20"
        and capability.get("functionSignature") == SWAP_EXECUTION_FUNCTION_SIGNATURE
        and capability.get("functionSelector") == SWAP_EXECUTION_FUNCTION_SELECTOR
        and normalized.dex.status == "active"
        and normalized.dex.program_address == capability.get("factoryAddress")
        and normalized.dex.adapter_kind == capability.get("adapterKind")
        and normalized.pool.status == "active"
        and normalized.pool.adapter.kind == capability.get("adapterKind")
        and normalized.pool.adapter.fee_numerator == "3"
        and normalized.pool.adapter.fee_denominator == "1000"
        and normalized.pool.token0_deployment_id == token0_id
        and normalized.pool.token1_deployment_id == token1_id
        and input_matches
        and output_matches
        and token0 is not None
        and token1 is not None
        and wrapped is not None
        and wrapped.chain_id == chain_id
        and wrapped.address == capability.get("wrappedNativeTokenAddress")
        and wrapped.standard == "erc20"
        and wrapped.status == "active"
        and native_wrap is not None
        and native_wrap.status == "active"
        and native_wrap.wrapped_token_deployment_id == wrapped_id
    )
    if not matches:
        _execution_fail(SwapExecutionErrorCode.UNSUPPORTED_EXECUTION)
    return capability
