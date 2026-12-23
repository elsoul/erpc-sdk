"""Simulate a prepared router call."""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping

from ..errors import ErpcJsonRpcError
from ..transport import HttpJsonRpcTransport
from ..types import RequestOptions
from ._abi import (
    _ERC20_ALLOWANCE_SELECTOR,
    _abi_call,
    _block_header,
    _encode_address_argument,
    _parse_decimal_quantity,
    _rpc_request,
    _rpc_selector,
)
from ._errors import SwapExecutionError, SwapExecutionErrorCode, SwapQuoteErrorCode, _execution_fail
from ._execution import (
    _assert_execution_deadline,
    _execution_uint_array_of_two,
    _execution_uint_word,
    _prepare_execution_context,
)
from ._state import _assert_freshness
from ._types import ExactInputSwapSimulation, _EvmState, _NormalizedExecutionRequest


def _is_recognized_execution_revert(error: object) -> bool:
    if not isinstance(error, ErpcJsonRpcError) or error.rpc_code not in {
        3,
        -32000,
        -32015,
        -32603,
    }:
        return False
    message = str(error).lower()
    return (
        "execution reverted" in message
        or "transaction reverted" in message
        or "vm execution error" in message
        or re.match(r"^revert(?:ed)?(?:\b|:)", message) is not None
    )


async def _simulate_execution(
    execution: _NormalizedExecutionRequest,
    capability: Mapping[str, object],
    transport: HttpJsonRpcTransport,
    options: RequestOptions,
    current_clock: Callable[[], int],
) -> ExactInputSwapSimulation:
    context = await _prepare_execution_context(
        execution, capability, transport, options, current_clock
    )

    selector = _rpc_selector(context.state.initial.block_hash)
    router_address = context.capability.get("routerAddress")
    if not isinstance(router_address, str):
        _execution_fail(SwapExecutionErrorCode.UNSUPPORTED_EXECUTION)
    input_address = context.preparation["allowance"]["tokenAddress"]
    allowance_data = (
        _ERC20_ALLOWANCE_SELECTOR
        + _encode_address_argument(execution.sender)
        + _encode_address_argument(router_address)
    )
    allowance_raw = await _rpc_request(
        transport,
        "eth_call",
        [_abi_call(input_address, allowance_data), selector],
        options,
    )
    current_allowance = _execution_uint_word(
        allowance_raw,
        SwapExecutionErrorCode.INSUFFICIENT_ALLOWANCE,
    )
    if current_allowance < execution.normalized.amount_in:
        _execution_fail(SwapExecutionErrorCode.INSUFFICIENT_ALLOWANCE)

    try:
        simulation_raw = await _rpc_request(
            transport,
            "eth_call",
            [
                {
                    "from": context.preparation["transaction"]["from"],
                    "to": context.preparation["transaction"]["to"],
                    "data": context.preparation["transaction"]["data"],
                    "value": "0x0",
                },
                selector,
            ],
            options,
        )
    except ErpcJsonRpcError as error:
        if _is_recognized_execution_revert(error):
            # The transport error is already credential-redacted. Do not
            # retain a provider/native exception as an execution cause.
            raise SwapExecutionError(
                SwapExecutionErrorCode.SIMULATION_REVERTED
            ) from None
        raise

    latest_after_simulation = _block_header(
        await _rpc_request(
            transport,
            "eth_getBlockByNumber",
            ["latest", False],
            options,
        )
    )
    _assert_freshness(
        _EvmState(context.state.initial, latest_after_simulation, context.state.reserves),
        execution.normalized.freshness,
        current_clock,
    )

    amounts = _execution_uint_array_of_two(simulation_raw)
    quote_amount_out = _parse_decimal_quantity(
        context.quote["amountOut"],
        SwapQuoteErrorCode.ARITHMETIC,
    )
    minimum_amount_out = _parse_decimal_quantity(
        context.preparation["minimumAmountOut"],
        SwapQuoteErrorCode.ARITHMETIC,
    )
    if (
        amounts[0] != execution.normalized.amount_in
        or amounts[1] != quote_amount_out
        or amounts[1] < minimum_amount_out
    ):
        _execution_fail(SwapExecutionErrorCode.INVALID_SIMULATION)

    _assert_execution_deadline(
        execution,
        context.state.initial.timestamp,
        current_clock(),
    )
    return {
        "simulationKind": "evm-call",
        "preparation": context.preparation,
        "snapshot": context.quote["snapshot"],
        "currentAllowance": str(current_allowance),
        "amounts": [str(amounts[0]), str(amounts[1])],
        "amountOut": str(amounts[1]),
    }
