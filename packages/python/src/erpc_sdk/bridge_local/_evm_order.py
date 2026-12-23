"""The Ethereum call that creates an order."""

from __future__ import annotations

from collections.abc import Mapping
from typing import cast

from ._address import _native_address_bytes, _uint64, _word_address
from ._encoding import (
    _bytes_to_hex,
    _concat,
    _encode_abi_bytes,
    _encode_abi_with_dynamics,
    _hex_to_bytes,
    _local_invalid,
    _pad32,
    _word_bytes32,
    _word_uint,
    _zero32,
)
from ._order import _swift_random
from ._route import _LocalCapability


def _build_evm_order_call(
    quote: Mapping[str, object],
    route: _LocalCapability,
    plan: Mapping[str, object],
    swapper_address: str,
    destination_address: str,
    minimum_intermediate_amount: str,
    cancel_fee: int,
    refund_fee: int,
    mode: int,
    order_nonce: str,
) -> str:
    order_words = [
        _word_uint(1),
        _word_bytes32(_native_address_bytes(swapper_address, route.source_chain_id)),
        _word_bytes32(_native_address_bytes(destination_address, route.destination_chain_id)),
        _word_uint(route.destination_wormhole_chain_id),
        _word_bytes32(_zero32()),
        _word_bytes32(
            _native_address_bytes(
                route.destination_token_address, route.destination_chain_id
            )
        ),
        _word_uint(_uint64(quote["minimumAmountOut"], positive=True)),
        _word_uint(0),
        _word_uint(cancel_fee),
        _word_uint(refund_fee),
        _word_uint(_uint64(quote["deadline"], positive=True)),
        _word_uint(0),
        _word_uint(mode),
        _word_bytes32(_swift_random(cast(str, quote["quoteId"]), order_nonce)),
    ]
    swift_call_data = "0xa3a30834" + _bytes_to_hex(
        _encode_abi_with_dynamics(
            [
                _word_address(route.source_usdc_address),
                _word_uint(_uint64(quote["amountIn"], positive=True)),
                *order_words,
            ],
            [b""],
        )
    )
    source_swap = plan.get("sourceSwap")
    if not isinstance(source_swap, Mapping):
        _local_invalid()
    if source_swap.get("kind") == "none":
        return "0xe4269fc4" + _bytes_to_hex(
            _encode_abi_with_dynamics(
                [
                    _word_address(route.source_usdc_address),
                    _word_uint(_uint64(quote["amountIn"], positive=True)),
                    _word_uint(0),
                    _word_uint(0),
                    _word_uint(0),
                    _word_bytes32(_zero32()),
                    _word_bytes32(_zero32()),
                    _word_address(route.swift_contract),
                ],
                [_hex_to_bytes(swift_call_data)],
            )
        )
    if source_swap.get("kind") != "evm-router":
        _local_invalid()
    router_address = cast(str, source_swap.get("routerAddress"))
    router_data = _hex_to_bytes(cast(str, source_swap.get("calldata")))
    router_offset = 13 * 32
    swift_offset = router_offset + 32 + len(_pad32(router_data))
    head = [
        _word_address(route.source_token_address),
        _word_uint(_uint64(quote["amountIn"], positive=True)),
        _word_uint(0),
        _word_uint(0),
        _word_uint(0),
        _word_bytes32(_zero32()),
        _word_bytes32(_zero32()),
        _word_address(router_address),
        _word_uint(router_offset),
        _word_address(route.source_usdc_address),
        _word_uint(_uint64(minimum_intermediate_amount, positive=True)),
        _word_address(route.swift_contract),
        _word_uint(swift_offset),
    ]
    return "0x30dedc57" + _bytes_to_hex(
        _concat(
            *head,
            _encode_abi_bytes(router_data),
            _encode_abi_bytes(_hex_to_bytes(swift_call_data)),
        )
    )
