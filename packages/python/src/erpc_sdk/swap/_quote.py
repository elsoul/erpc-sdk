"""Calculate a quote from the state of its pool."""

from __future__ import annotations

from ..dex_catalog import DEX_CATALOG_CONTENT_DIGEST
from ..token_catalog import TOKEN_CATALOG_CONTENT_DIGEST, get_token_deployment
from ._abi import _ensure_uint256, _parse_decimal_quantity
from ._errors import SwapQuoteErrorCode, _fail
from ._types import ExactInputQuoteResult, _EvmState, _NormalizedRequest


def _calculate_quote(
    normalized: _NormalizedRequest,
    state: _EvmState,
) -> tuple[int, int, int]:
    fee_numerator = _parse_decimal_quantity(
        normalized.pool.adapter.fee_numerator,
        SwapQuoteErrorCode.ARITHMETIC,
    )
    fee_denominator = _parse_decimal_quantity(
        normalized.pool.adapter.fee_denominator,
        SwapQuoteErrorCode.ARITHMETIC,
    )
    if fee_denominator <= fee_numerator:
        _fail(SwapQuoteErrorCode.ARITHMETIC)
    token0 = get_token_deployment(normalized.pool.token0_deployment_id)
    if token0 is None or not token0.address or not normalized.input_token.address:
        _fail(SwapQuoteErrorCode.INVALID_POOL_STATE)
    input_is_token0 = normalized.input_token.address.lower() == token0.address.lower()
    reserve_in = state.reserves.reserve0 if input_is_token0 else state.reserves.reserve1
    reserve_out = state.reserves.reserve1 if input_is_token0 else state.reserves.reserve0
    if reserve_in <= 0 or reserve_out <= 0:
        _fail(SwapQuoteErrorCode.INSUFFICIENT_LIQUIDITY)

    adjusted = _ensure_uint256(normalized.amount_in * (fee_denominator - fee_numerator))
    denominator = _ensure_uint256(reserve_in * fee_denominator + adjusted)
    if denominator <= 0:
        _fail(SwapQuoteErrorCode.ARITHMETIC)
    numerator = _ensure_uint256(adjusted * reserve_out)
    amount_out = numerator // denominator
    _ensure_uint256(amount_out)
    if amount_out <= 0 or amount_out > reserve_out:
        _fail(SwapQuoteErrorCode.INSUFFICIENT_LIQUIDITY)
    return amount_out, fee_numerator, fee_denominator


def _quote_result(
    normalized: _NormalizedRequest,
    state: _EvmState,
    amount_out: int,
    fee_numerator: int,
    fee_denominator: int,
) -> ExactInputQuoteResult:
    return {
        "quoteKind": "exact-input",
        "chainId": normalized.chain_id,
        "poolDefinitionId": normalized.pool_definition_id,
        "dexDeploymentId": normalized.pool.dex_deployment_id,
        "adapterKind": normalized.pool.adapter.kind,
        "inputTokenDeploymentId": normalized.input_token_deployment_id,
        "outputTokenDeploymentId": normalized.output_token_deployment_id,
        "amountIn": str(normalized.amount_in),
        "amountOut": str(amount_out),
        "fee": {
            "numerator": str(fee_numerator),
            "denominator": str(fee_denominator),
        },
        "snapshot": {
            "kind": "evm-block",
            "blockNumber": str(state.initial.number),
            "blockHash": state.initial.block_hash,
            "blockTimestamp": str(state.initial.timestamp),
        },
        "tokenCatalogDigest": TOKEN_CATALOG_CONTENT_DIGEST,
        "dexCatalogDigest": DEX_CATALOG_CONTENT_DIGEST,
    }
