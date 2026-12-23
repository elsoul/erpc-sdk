"""The swap client."""

from __future__ import annotations

import time
from collections.abc import Callable

from ..dex_catalog import DEX_CHAIN_IDS
from ..errors import ErpcAbortedError
from ..transport import HttpJsonRpcTransport
from ..types import DEFAULT_REQUEST_OPTIONS, RequestOptions
from ._capabilities import SUPPORTED_QUOTE_ADAPTER, _execution_capability_for
from ._errors import SwapQuoteErrorCode, _fail
from ._execution import _prepare_execution_context
from ._quote import _calculate_quote, _quote_result
from ._request import _normalize_execution_request, _normalize_request
from ._simulation import _simulate_execution
from ._state import _assert_freshness, _read_evm_state
from ._types import (
    ExactInputQuoteResult,
    ExactInputSwapPreparation,
    ExactInputSwapSimulation,
    _NormalizedRequest,
)


class SwapClient:
    """Configured RPC-backed swap quote client.

    ``_clock`` is intentionally private and exists for deterministic package
    tests. The normal :class:`ErpcClient` construction leaves it unset and
    uses the local wall clock.
    """

    def __init__(
        self,
        ethereum: HttpJsonRpcTransport,
        avalanche: HttpJsonRpcTransport,
        *,
        _clock: Callable[[], int] | None = None,
    ) -> None:
        self._ethereum = ethereum
        self._avalanche = avalanche
        self._clock = _clock

    async def quote_exact_input(
        self,
        request: object,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> ExactInputQuoteResult:
        """Read a consistent EVM V2 snapshot and calculate an exact-input quote."""

        normalized = _normalize_request(request)
        if (
            normalized.pool.adapter.kind != SUPPORTED_QUOTE_ADAPTER
            or normalized.dex.adapter_kind != SUPPORTED_QUOTE_ADAPTER
        ):
            _fail(SwapQuoteErrorCode.UNSUPPORTED_ADAPTER)
        if normalized.chain_id == DEX_CHAIN_IDS["ethereum"]:
            transport = self._ethereum
        elif normalized.chain_id == DEX_CHAIN_IDS["avalancheC"]:
            transport = self._avalanche
        else:
            _fail(SwapQuoteErrorCode.UNSUPPORTED_ADAPTER)

        if options.cancel_event is not None and options.cancel_event.is_set():
            raise ErpcAbortedError()
        state = await _read_evm_state(transport, normalized, options, self._current_clock_seconds)
        # Recheck immediately before decoding/calculating the result so a
        # test clock or a moving wall clock cannot silently age the quote.
        _assert_freshness(state, normalized.freshness, self._current_clock_seconds)
        amount_out, fee_numerator, fee_denominator = _calculate_quote(normalized, state)
        return _quote_result(
            normalized,
            state,
            amount_out,
            fee_numerator,
            fee_denominator,
        )

    def _transport_for_normalized(self, normalized: _NormalizedRequest) -> HttpJsonRpcTransport:
        if normalized.chain_id == DEX_CHAIN_IDS["ethereum"]:
            return self._ethereum
        if normalized.chain_id == DEX_CHAIN_IDS["avalancheC"]:
            return self._avalanche
        _fail(SwapQuoteErrorCode.UNSUPPORTED_ADAPTER)

    async def prepare_exact_input_swap(
        self,
        request: object,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> ExactInputSwapPreparation:
        """Prepare unsigned ERC20-to-ERC20 router calldata from fresh RPC data."""

        execution = _normalize_execution_request(request, self._current_clock_seconds)
        capability = _execution_capability_for(execution.normalized)
        transport = self._transport_for_normalized(execution.normalized)
        context = await _prepare_execution_context(
            execution, capability, transport, options, self._current_clock_seconds
        )
        return context.preparation

    async def simulate_exact_input_swap(
        self,
        request: object,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> ExactInputSwapSimulation:
        """Prepare and simulate an unsigned router call through configured RPC."""

        execution = _normalize_execution_request(request, self._current_clock_seconds)
        capability = _execution_capability_for(execution.normalized)
        transport = self._transport_for_normalized(execution.normalized)
        return await _simulate_execution(
            execution, capability, transport, options, self._current_clock_seconds
        )

    def _current_clock_seconds(self) -> int:
        value = int(time.time()) if self._clock is None else self._clock()
        if isinstance(value, bool) or not isinstance(value, int):
            _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)
        return value
