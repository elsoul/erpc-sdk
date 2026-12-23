"""Encode the router call, and prepare it from fresh reads."""

from __future__ import annotations

from collections.abc import Callable, Mapping

from .._swap_execution_capabilities_data import (
    SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST,
    SWAP_EXECUTION_FUNCTION_SELECTOR,
)
from .._token_catalog_data import TokenDeployment
from ..transport import HttpJsonRpcTransport
from ..types import RequestOptions
from ._abi import (
    _EVM_ADDRESS,
    _ROUTER_FACTORY_SELECTOR,
    _ROUTER_GET_AMOUNTS_OUT_SELECTOR,
    _abi_call,
    _address_word,
    _block_header,
    _encode_address_argument,
    _ensure_uint256,
    _parse_decimal_quantity,
    _parse_hex_bytes,
    _rpc_request,
    _rpc_selector,
)
from ._errors import SwapExecutionErrorCode, SwapQuoteErrorCode, _fail
from ._quote import _calculate_quote, _quote_result
from ._state import _assert_freshness, _read_evm_state
from ._types import (
    ExactInputQuoteResult,
    ExactInputSwapPathEntry,
    ExactInputSwapPreparation,
    ExactInputSwapTransaction,
    _EvmState,
    _NormalizedExecutionRequest,
    _PreparedExecutionContext,
)


def _execution_uint_array_of_two(value: object) -> tuple[int, int]:
    # offset, length, and two values are exactly four ABI words. Reject both
    # truncated and trailing data instead of silently accepting a prefix.
    payload = _parse_hex_bytes(value, 128, SwapExecutionErrorCode.INVALID_SIMULATION)[2:]
    offset, length, first, second = (int(payload[at : at + 64], 16) for at in range(0, 256, 64))
    if offset != 0x20 or length != 2:
        _fail(SwapExecutionErrorCode.INVALID_SIMULATION)
    return first, second


def _encode_execution_uint256_word(value: int) -> str:
    _ensure_uint256(value)
    return format(value, "064x")


def _execution_token_address(token: TokenDeployment) -> str:
    if token.address is None or _EVM_ADDRESS.fullmatch(token.address) is None:
        _fail(SwapExecutionErrorCode.INVALID_SIMULATION)
    return token.address.lower()


def _execution_get_amounts_out_data(amount_in: int, input_address: str, output_address: str) -> str:
    return (
        _ROUTER_GET_AMOUNTS_OUT_SELECTOR
        + _encode_execution_uint256_word(amount_in)
        + _encode_execution_uint256_word(0x40)
        + _encode_execution_uint256_word(2)
        + _encode_address_argument(input_address)
        + _encode_address_argument(output_address)
    )


def _execution_swap_data(
    amount_in: int,
    minimum_amount_out: int,
    input_address: str,
    output_address: str,
    recipient: str,
    deadline: int,
) -> str:
    return (
        SWAP_EXECUTION_FUNCTION_SELECTOR
        + _encode_execution_uint256_word(amount_in)
        + _encode_execution_uint256_word(minimum_amount_out)
        + _encode_execution_uint256_word(0xA0)
        + _encode_address_argument(recipient)
        + _encode_execution_uint256_word(deadline)
        + _encode_execution_uint256_word(2)
        + _encode_address_argument(input_address)
        + _encode_address_argument(output_address)
    )


def _assert_execution_deadline(
    execution: _NormalizedExecutionRequest,
    quote_timestamp: int,
    completion_clock: int,
) -> None:
    if execution.deadline_value <= quote_timestamp or execution.deadline_value <= completion_clock:
        _fail(SwapExecutionErrorCode.INVALID_ARGUMENT)


def _build_execution_preparation(
    execution: _NormalizedExecutionRequest,
    capability: Mapping[str, object],
    quote: ExactInputQuoteResult,
) -> ExactInputSwapPreparation:
    input_address = _execution_token_address(execution.normalized.input_token)
    output_address = _execution_token_address(execution.normalized.output_token)
    quote_amount_out = _parse_decimal_quantity(
        quote["amountOut"],
        SwapQuoteErrorCode.ARITHMETIC,
    )
    product = quote_amount_out * (10000 - execution.slippage_bps)
    _ensure_uint256(product, SwapQuoteErrorCode.ARITHMETIC)
    minimum_amount_out = product // 10000
    if minimum_amount_out <= 0:
        _fail(SwapExecutionErrorCode.INVALID_ARGUMENT)

    router_address = capability.get("routerAddress")
    if not isinstance(router_address, str):
        _fail(SwapExecutionErrorCode.UNSUPPORTED_EXECUTION)
    transaction: ExactInputSwapTransaction = {
        "kind": "evm-unsigned-transaction",
        "chainId": quote["chainId"],
        "from": execution.sender,
        "to": router_address,
        "data": _execution_swap_data(
            execution.normalized.amount_in,
            minimum_amount_out,
            input_address,
            output_address,
            execution.recipient,
            execution.deadline_value,
        ),
        "value": "0",
    }
    path: list[ExactInputSwapPathEntry] = [
        {
            "tokenDeploymentId": execution.normalized.input_token_deployment_id,
            "address": input_address,
            "standard": "erc20",
            "representationKind": execution.normalized.input_token.representation_kind,
        },
        {
            "tokenDeploymentId": execution.normalized.output_token_deployment_id,
            "address": output_address,
            "standard": "erc20",
            "representationKind": execution.normalized.output_token.representation_kind,
        },
    ]
    return {
        "preparationKind": "evm-router-v2-exact-input",
        "executionCapabilityId": str(capability["swapExecutionCapabilityId"]),
        "executionCapabilityDigest": SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST,
        "quote": quote,
        "minimumAmountOut": str(minimum_amount_out),
        "slippageBps": execution.slippage_bps,
        "deadline": execution.deadline,
        "recipient": execution.recipient,
        "path": path,
        "transaction": transaction,
        "allowance": {
            "tokenDeploymentId": execution.normalized.input_token_deployment_id,
            "tokenAddress": input_address,
            "owner": execution.sender,
            "spender": router_address,
            "requiredAmount": quote["amountIn"],
        },
    }


async def _prepare_execution_context(
    execution: _NormalizedExecutionRequest,
    capability: Mapping[str, object],
    transport: HttpJsonRpcTransport,
    options: RequestOptions,
    current_clock: Callable[[], int],
) -> _PreparedExecutionContext:
    # Reuse the existing eleven-call quote path verbatim. Router reads are
    # appended only after the quote has passed its own freshness checks.
    state = await _read_evm_state(transport, execution.normalized, options, current_clock)
    _assert_freshness(state, execution.normalized.freshness, current_clock)
    amount_out, fee_numerator, fee_denominator = _calculate_quote(
        execution.normalized,
        state,
    )
    quote = _quote_result(
        execution.normalized,
        state,
        amount_out,
        fee_numerator,
        fee_denominator,
    )
    if execution.deadline_value <= state.initial.timestamp:
        _fail(SwapExecutionErrorCode.INVALID_ARGUMENT)

    input_address = _execution_token_address(execution.normalized.input_token)
    output_address = _execution_token_address(execution.normalized.output_token)
    router_address = capability.get("routerAddress")
    factory_address = capability.get("factoryAddress")
    wrapped_selector = capability.get("wrappedNativeFunctionSelector")
    if (
        not isinstance(router_address, str)
        or not isinstance(factory_address, str)
        or not isinstance(wrapped_selector, str)
    ):
        _fail(SwapExecutionErrorCode.UNSUPPORTED_EXECUTION)
    selector = _rpc_selector(state.initial.block_hash)

    router_code_raw = await _rpc_request(
        transport,
        "eth_getCode",
        [router_address, selector],
        options,
    )
    router_code = _parse_hex_bytes(
        router_code_raw, code=SwapExecutionErrorCode.INVALID_SIMULATION
    )
    if len(router_code) <= 2:
        _fail(SwapExecutionErrorCode.INVALID_SIMULATION)

    router_factory_raw = await _rpc_request(
        transport,
        "eth_call",
        [_abi_call(router_address, _ROUTER_FACTORY_SELECTOR), selector],
        options,
    )
    router_factory = _address_word(router_factory_raw, SwapExecutionErrorCode.INVALID_SIMULATION)
    if router_factory != factory_address:
        _fail(SwapExecutionErrorCode.PROGRAM_MISMATCH)

    wrapped_native_raw = await _rpc_request(
        transport,
        "eth_call",
        [_abi_call(router_address, wrapped_selector), selector],
        options,
    )
    wrapped_native = _address_word(wrapped_native_raw, SwapExecutionErrorCode.INVALID_SIMULATION)
    if wrapped_native != capability.get("wrappedNativeTokenAddress"):
        _fail(SwapExecutionErrorCode.PROGRAM_MISMATCH)

    amounts_out_raw = await _rpc_request(
        transport,
        "eth_call",
        [
            _abi_call(
                router_address,
                _execution_get_amounts_out_data(
                    execution.normalized.amount_in,
                    input_address,
                    output_address,
                ),
            ),
            selector,
        ],
        options,
    )
    amounts_out = _execution_uint_array_of_two(amounts_out_raw)
    quote_amount_out = _parse_decimal_quantity(
        quote["amountOut"],
        SwapQuoteErrorCode.ARITHMETIC,
    )
    if amounts_out != (execution.normalized.amount_in, quote_amount_out):
        _fail(SwapExecutionErrorCode.INVALID_SIMULATION)

    latest_after_router_reads = _block_header(
        await _rpc_request(
            transport,
            "eth_getBlockByNumber",
            ["latest", False],
            options,
        )
    )
    _assert_freshness(
        _EvmState(state.initial, latest_after_router_reads, state.reserves),
        execution.normalized.freshness,
        current_clock,
    )
    preparation = _build_execution_preparation(execution, capability, quote)
    _assert_execution_deadline(
        execution,
        state.initial.timestamp,
        current_clock(),
    )
    return _PreparedExecutionContext(
        capability=capability,
        state=state,
        quote=quote,
        preparation=preparation,
    )
