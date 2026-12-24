"""The errors of quotes and executions, and their fixed messages."""

from __future__ import annotations

from enum import StrEnum
from typing import Final, NoReturn, TypeAlias

from ..errors import _reduce_error


class SwapQuoteErrorCode(StrEnum):
    """Stable machine-readable errors produced by local quote validation."""

    INVALID_ARGUMENT = "SWAP_INVALID_ARGUMENT"
    UNSUPPORTED_CHAIN = "SWAP_UNSUPPORTED_CHAIN"
    UNKNOWN_POOL = "SWAP_UNKNOWN_POOL"
    UNKNOWN_TOKEN = "SWAP_UNKNOWN_TOKEN"
    TOKEN_NOT_ACTIVE = "SWAP_TOKEN_NOT_ACTIVE"
    UNSUPPORTED_TOKEN_STANDARD = "SWAP_UNSUPPORTED_TOKEN_STANDARD"
    UNSUPPORTED_TOKEN = "SWAP_UNSUPPORTED_TOKEN"
    UNSUPPORTED_ADAPTER = "SWAP_UNSUPPORTED_ADAPTER"
    CHAIN_MISMATCH = "SWAP_CHAIN_MISMATCH"
    POOL_TOKEN_MISMATCH = "SWAP_POOL_TOKEN_MISMATCH"
    PROGRAM_MISMATCH = "SWAP_PROGRAM_MISMATCH"
    INVALID_POOL_STATE = "SWAP_INVALID_POOL_STATE"
    STATE_STALE = "SWAP_STATE_STALE"
    INSUFFICIENT_LIQUIDITY = "SWAP_INSUFFICIENT_LIQUIDITY"
    ARITHMETIC = "SWAP_ARITHMETIC"

    # Keep the prefixed spellings available for callers that use the shared
    # cross-language error identifiers as enum members.
    SWAP_INVALID_ARGUMENT = INVALID_ARGUMENT
    SWAP_UNSUPPORTED_CHAIN = UNSUPPORTED_CHAIN
    SWAP_UNKNOWN_POOL = UNKNOWN_POOL
    SWAP_UNKNOWN_TOKEN = UNKNOWN_TOKEN
    SWAP_TOKEN_NOT_ACTIVE = TOKEN_NOT_ACTIVE
    SWAP_UNSUPPORTED_TOKEN_STANDARD = UNSUPPORTED_TOKEN_STANDARD
    SWAP_UNSUPPORTED_TOKEN = UNSUPPORTED_TOKEN
    SWAP_UNSUPPORTED_ADAPTER = UNSUPPORTED_ADAPTER
    SWAP_CHAIN_MISMATCH = CHAIN_MISMATCH
    SWAP_POOL_TOKEN_MISMATCH = POOL_TOKEN_MISMATCH
    SWAP_PROGRAM_MISMATCH = PROGRAM_MISMATCH
    SWAP_INVALID_POOL_STATE = INVALID_POOL_STATE
    SWAP_STATE_STALE = STATE_STALE
    SWAP_INSUFFICIENT_LIQUIDITY = INSUFFICIENT_LIQUIDITY
    SWAP_ARITHMETIC = ARITHMETIC


SWAP_QUOTE_ERROR_MESSAGES: Final[dict[SwapQuoteErrorCode, str]] = {
    SwapQuoteErrorCode.INVALID_ARGUMENT: "Swap request is invalid",
    SwapQuoteErrorCode.UNSUPPORTED_CHAIN: "Swap chain is unsupported",
    SwapQuoteErrorCode.UNKNOWN_POOL: "Swap pool is unknown",
    SwapQuoteErrorCode.UNKNOWN_TOKEN: "Swap token is unknown",
    SwapQuoteErrorCode.TOKEN_NOT_ACTIVE: "Swap token is not active",
    SwapQuoteErrorCode.UNSUPPORTED_TOKEN_STANDARD: "Swap token standard is unsupported",
    SwapQuoteErrorCode.UNSUPPORTED_TOKEN: "Swap token is unsupported for the selected pool",
    SwapQuoteErrorCode.UNSUPPORTED_ADAPTER: "Swap adapter is unsupported",
    SwapQuoteErrorCode.CHAIN_MISMATCH: "Swap chain does not match the selected records",
    SwapQuoteErrorCode.POOL_TOKEN_MISMATCH: "Swap pool tokens do not match the request",
    SwapQuoteErrorCode.PROGRAM_MISMATCH: "Swap program does not match the selected records",
    SwapQuoteErrorCode.INVALID_POOL_STATE: "Swap pool state is invalid",
    SwapQuoteErrorCode.STATE_STALE: "Swap pool state is stale",
    SwapQuoteErrorCode.INSUFFICIENT_LIQUIDITY: "Swap pool liquidity is insufficient",
    SwapQuoteErrorCode.ARITHMETIC: "Swap arithmetic overflowed or produced an invalid result",
}

# What to pass instead. Only the text of an error has it.
_ADVICE: Final[dict[SwapQuoteErrorCode, str]] = {
    SwapQuoteErrorCode.UNSUPPORTED_CHAIN: "; quotes work on Ethereum and Avalanche C-Chain",
    SwapQuoteErrorCode.UNSUPPORTED_TOKEN_STANDARD: "; pass WETH for ETH, and WAVAX for AVAX",
}


class SwapQuoteError(Exception):
    """A deterministic quote-domain error.

    Existing transport, timeout, cancellation, and JSON-RPC exceptions are
    deliberately not wrapped by the quote client and therefore retain their
    native type and source.
    """

    code: SwapQuoteErrorCode

    def __init__(self, code: SwapQuoteErrorCode) -> None:
        self.code = code
        super().__init__(SWAP_QUOTE_ERROR_MESSAGES[code] + _ADVICE.get(code, ""))

    __reduce__ = _reduce_error


class SwapExecutionErrorCode(StrEnum):
    """Stable machine-readable errors produced by execution preflight."""

    INVALID_ARGUMENT = "SWAP_EXECUTION_INVALID_ARGUMENT"
    UNSUPPORTED_EXECUTION = "SWAP_UNSUPPORTED_EXECUTION"
    PROGRAM_MISMATCH = "SWAP_PROGRAM_MISMATCH"
    INSUFFICIENT_ALLOWANCE = "SWAP_INSUFFICIENT_ALLOWANCE"
    SIMULATION_REVERTED = "SWAP_SIMULATION_REVERTED"
    INVALID_SIMULATION = "SWAP_INVALID_SIMULATION"

    # Keep the prefixed spellings available for callers that use the shared
    # cross-language error identifiers as enum members.
    SWAP_EXECUTION_INVALID_ARGUMENT = INVALID_ARGUMENT
    SWAP_UNSUPPORTED_EXECUTION = UNSUPPORTED_EXECUTION
    SWAP_PROGRAM_MISMATCH = PROGRAM_MISMATCH
    SWAP_INSUFFICIENT_ALLOWANCE = INSUFFICIENT_ALLOWANCE
    SWAP_SIMULATION_REVERTED = SIMULATION_REVERTED
    SWAP_INVALID_SIMULATION = INVALID_SIMULATION


SWAP_EXECUTION_ERROR_MESSAGES: Final[dict[SwapExecutionErrorCode, str]] = {
    SwapExecutionErrorCode.INVALID_ARGUMENT: "Swap execution request is invalid",
    SwapExecutionErrorCode.UNSUPPORTED_EXECUTION: (
        "Swap execution is unsupported for the selected records"
    ),
    SwapExecutionErrorCode.PROGRAM_MISMATCH: "Swap program does not match the selected records",
    SwapExecutionErrorCode.INSUFFICIENT_ALLOWANCE: "Swap allowance is insufficient",
    SwapExecutionErrorCode.SIMULATION_REVERTED: "Swap simulation reverted",
    SwapExecutionErrorCode.INVALID_SIMULATION: "Swap simulation result is invalid",
}


class SwapExecutionError(Exception):
    """A deterministic unsigned-preparation or simulation error.

    Quote-domain failures, transport errors, cancellation, and non-revert
    JSON-RPC errors retain their existing native Python error types. Only the
    final router call's recognized execution-revert responses are converted
    into this error family.
    """

    code: SwapExecutionErrorCode

    def __init__(self, code: SwapExecutionErrorCode) -> None:
        self.code = code
        super().__init__(SWAP_EXECUTION_ERROR_MESSAGES[code])

    __reduce__ = _reduce_error


_SwapErrorCode: TypeAlias = SwapQuoteErrorCode | SwapExecutionErrorCode


def _fail(code: _SwapErrorCode, field: str | None = None) -> NoReturn:
    """Raise the error that the code belongs to.

    ``field`` is the one field of a quote request that is wrong. The text names it, but never
    has its value.
    """
    if isinstance(code, SwapQuoteErrorCode):
        error = SwapQuoteError(code)
        if field is not None:
            error.args = (f"{error}: {field}",)
        raise error
    raise SwapExecutionError(code)
