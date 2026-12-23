"""Read the pool at one block, and refuse a state that is too old."""

from __future__ import annotations

from collections.abc import Callable

from ..token_catalog import get_token_deployment
from ..transport import HttpJsonRpcTransport
from ..types import RequestOptions
from ._abi import (
    _FACTORY_GET_PAIR_SELECTOR,
    _PAIR_FACTORY_SELECTOR,
    _PAIR_GET_RESERVES_SELECTOR,
    _PAIR_TOKEN0_SELECTOR,
    _PAIR_TOKEN1_SELECTOR,
    _abi_call,
    _address_word,
    _assert_chain_id,
    _block_header,
    _encode_address_argument,
    _parse_hex_bytes,
    _reserve_words,
    _rpc_request,
    _rpc_selector,
)
from ._errors import SwapQuoteErrorCode, _fail
from ._types import _EvmState, _Freshness, _NormalizedRequest, _Reserves


async def _read_evm_state(
    transport: HttpJsonRpcTransport,
    normalized: _NormalizedRequest,
    options: RequestOptions,
    current_clock: Callable[[], int],
) -> _EvmState:
    chain_value = await _rpc_request(transport, "eth_chainId", [], options)
    _assert_chain_id(chain_value, normalized.pool.chain_id)
    initial = _block_header(
        await _rpc_request(transport, "eth_getBlockByNumber", ["latest", False], options)
    )
    selector = _rpc_selector(initial.block_hash)

    # Keep all state responses opaque until both final headers have passed
    # freshness and reorg checks. This gives stale state precedence over a
    # malformed ABI response received from the same snapshot.
    factory_code_raw = await _rpc_request(
        transport,
        "eth_getCode",
        [normalized.dex.program_address, selector],
        options,
    )
    pool_code_raw = await _rpc_request(
        transport,
        "eth_getCode",
        [normalized.pool.address, selector],
        options,
    )
    token0 = get_token_deployment(normalized.pool.token0_deployment_id)
    token1 = get_token_deployment(normalized.pool.token1_deployment_id)
    if token0 is None or token1 is None or not token0.address or not token1.address:
        _fail(SwapQuoteErrorCode.INVALID_POOL_STATE)
    pair_data = (
        _FACTORY_GET_PAIR_SELECTOR
        + _encode_address_argument(token0.address)
        + _encode_address_argument(token1.address)
    )
    factory_pair_raw = await _rpc_request(
        transport,
        "eth_call",
        [_abi_call(normalized.dex.program_address, pair_data), selector],
        options,
    )
    pair_factory_raw = await _rpc_request(
        transport,
        "eth_call",
        [_abi_call(normalized.pool.address, _PAIR_FACTORY_SELECTOR), selector],
        options,
    )
    pair_token0_raw = await _rpc_request(
        transport,
        "eth_call",
        [_abi_call(normalized.pool.address, _PAIR_TOKEN0_SELECTOR), selector],
        options,
    )
    pair_token1_raw = await _rpc_request(
        transport,
        "eth_call",
        [_abi_call(normalized.pool.address, _PAIR_TOKEN1_SELECTOR), selector],
        options,
    )
    reserves_raw = await _rpc_request(
        transport,
        "eth_call",
        [_abi_call(normalized.pool.address, _PAIR_GET_RESERVES_SELECTOR), selector],
        options,
    )

    latest_after_reads = _block_header(
        await _rpc_request(transport, "eth_getBlockByNumber", ["latest", False], options)
    )
    reread = _block_header(
        await _rpc_request(
            transport,
            "eth_getBlockByNumber",
            [f"0x{initial.number:x}", False],
            options,
        )
    )
    if (
        reread.number != initial.number
        or reread.block_hash != initial.block_hash
        or reread.timestamp != initial.timestamp
    ):
        _fail(SwapQuoteErrorCode.STATE_STALE)

    buffered = _EvmState(initial, latest_after_reads, _Reserves(0, 0))
    _assert_freshness(buffered, normalized.freshness, current_clock)

    factory_code = _parse_hex_bytes(factory_code_raw)
    if len(factory_code) <= 2:
        _fail(SwapQuoteErrorCode.PROGRAM_MISMATCH)
    pool_code = _parse_hex_bytes(pool_code_raw)
    if len(pool_code) <= 2:
        _fail(SwapQuoteErrorCode.INVALID_POOL_STATE)
    factory_pair = _address_word(factory_pair_raw)
    if factory_pair != normalized.pool.address:
        _fail(SwapQuoteErrorCode.PROGRAM_MISMATCH)
    pair_factory = _address_word(pair_factory_raw)
    if pair_factory != normalized.dex.program_address:
        _fail(SwapQuoteErrorCode.PROGRAM_MISMATCH)
    pair_token0 = _address_word(pair_token0_raw)
    pair_token1 = _address_word(pair_token1_raw)
    if pair_token0 != token0.address.lower() or pair_token1 != token1.address.lower():
        _fail(SwapQuoteErrorCode.POOL_TOKEN_MISMATCH)
    reserves = _reserve_words(reserves_raw)
    return _EvmState(initial, latest_after_reads, reserves)


def _assert_freshness(
    state: _EvmState,
    freshness: _Freshness,
    current_clock: Callable[[], int],
) -> None:
    now = current_clock()
    initial_age = now - state.initial.timestamp
    if (
        initial_age < -freshness.max_clock_skew_seconds
        or initial_age > freshness.max_block_age_seconds
    ):
        _fail(SwapQuoteErrorCode.STATE_STALE)
    latest_age = now - state.latest_after_reads.timestamp
    if (
        latest_age < -freshness.max_clock_skew_seconds
        or latest_age > freshness.max_block_age_seconds
    ):
        _fail(SwapQuoteErrorCode.STATE_STALE)
    if (
        state.latest_after_reads.number < state.initial.number
        or state.latest_after_reads.number - state.initial.number > freshness.max_block_lag
    ):
        _fail(SwapQuoteErrorCode.STATE_STALE)
    if (
        state.latest_after_reads.number == state.initial.number
        and state.latest_after_reads.block_hash != state.initial.block_hash
    ):
        _fail(SwapQuoteErrorCode.STATE_STALE)
    if (
        state.latest_after_reads.number > state.initial.number
        and state.latest_after_reads.timestamp < state.initial.timestamp
    ):
        _fail(SwapQuoteErrorCode.STATE_STALE)
    if (
        state.latest_after_reads.number == state.initial.number
        and state.latest_after_reads.block_hash == state.initial.block_hash
        and state.latest_after_reads.timestamp != state.initial.timestamp
    ):
        _fail(SwapQuoteErrorCode.STATE_STALE)
