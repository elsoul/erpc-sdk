"""Bounded numbers, ABI words, selectors, block headers, and one RPC call."""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Final, cast

from ..dex_catalog import DEX_CHAIN_IDS
from ..errors import ErpcAbortedError
from ..transport import HttpJsonRpcTransport
from ..types import JsonRpcParams, RequestOptions
from ._errors import SwapQuoteErrorCode, _fail, _SwapErrorCode
from ._types import _Header, _Reserves

_UINT256_MAX: Final = (1 << 256) - 1
_UINT112_MAX: Final = (1 << 112) - 1
_UINT32_MAX: Final = (1 << 32) - 1
_CANONICAL_DECIMAL = re.compile(r"(?:0|[1-9][0-9]*)")
_HEX_BYTES = re.compile(r"0x[0-9a-fA-F]*")
_HEX_QUANTITY = re.compile(r"0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)")
_EVM_ADDRESS = re.compile(r"0x[0-9a-fA-F]{40}")
_EVM_NETWORK_IDS: Final[dict[str, int]] = {
    DEX_CHAIN_IDS["ethereum"]: 1,
    DEX_CHAIN_IDS["avalancheC"]: 43114,
}

_FACTORY_GET_PAIR_SELECTOR = "0xe6a43905"
_PAIR_FACTORY_SELECTOR = "0xc45a0155"
_PAIR_TOKEN0_SELECTOR = "0x0dfe1681"
_PAIR_TOKEN1_SELECTOR = "0xd21220a7"
_PAIR_GET_RESERVES_SELECTOR = "0x0902f1ac"

_ROUTER_FACTORY_SELECTOR = "0xc45a0155"
_ROUTER_GET_AMOUNTS_OUT_SELECTOR = "0xd06ca61f"
_ERC20_ALLOWANCE_SELECTOR = "0xdd62ed3e"


def _as_mapping(value: object) -> Mapping[str, object] | None:
    if not isinstance(value, Mapping):
        return None
    return cast(Mapping[str, object], value)


def _ensure_uint256(value: int, code: SwapQuoteErrorCode = SwapQuoteErrorCode.ARITHMETIC) -> int:
    if isinstance(value, bool) or value < 0 or value > _UINT256_MAX:
        _fail(code)
    return value


def _parse_hex_bytes(
    value: object,
    expected_bytes: int | None = None,
    code: _SwapErrorCode = SwapQuoteErrorCode.INVALID_POOL_STATE,
) -> str:
    if not isinstance(value, str) or _HEX_BYTES.fullmatch(value) is None or len(value) % 2 != 0:
        _fail(code)
    if expected_bytes is not None and len(value) != expected_bytes * 2 + 2:
        _fail(code)
    return value.lower()


def _parse_hex_quantity(
    value: object,
    code: SwapQuoteErrorCode = SwapQuoteErrorCode.INVALID_POOL_STATE,
) -> int:
    if not isinstance(value, str) or len(value) > 66 or _HEX_QUANTITY.fullmatch(value) is None:
        _fail(code)
    try:
        parsed = int(value, 16)
    except ValueError:
        _fail(code)
    return _ensure_uint256(parsed, code)


def _parse_decimal_quantity(
    value: object, code: _SwapErrorCode, minimum: int = 0, field: str | None = None
) -> int:
    if (
        not isinstance(value, str)
        or len(value) > 78
        or _CANONICAL_DECIMAL.fullmatch(value) is None
    ):
        _fail(code, field)
    parsed = int(value, 10)
    if parsed < minimum or parsed > _UINT256_MAX:
        _fail(code, field)
    return parsed


def _address_word(
    value: object, code: _SwapErrorCode = SwapQuoteErrorCode.INVALID_POOL_STATE
) -> str:
    word = _parse_hex_bytes(value, 32, code)[2:]
    if not word.startswith("0" * 24):
        _fail(code)
    return "0x" + word[24:]


def _uint_word(
    value: object,
    maximum: int = _UINT256_MAX,
    code: _SwapErrorCode = SwapQuoteErrorCode.INVALID_POOL_STATE,
) -> int:
    parsed = int(_parse_hex_bytes(value, 32, code)[2:], 16)
    if parsed > maximum:
        _fail(code)
    return parsed


def _reserve_words(value: object) -> _Reserves:
    bytes_value = _parse_hex_bytes(value, 96)[2:]
    reserve0 = _uint_word("0x" + bytes_value[0:64], _UINT112_MAX)
    reserve1 = _uint_word("0x" + bytes_value[64:128], _UINT112_MAX)
    _uint_word("0x" + bytes_value[128:192], _UINT32_MAX)
    return _Reserves(reserve0, reserve1)


def _block_header(value: object) -> _Header:
    mapping = _as_mapping(value)
    if mapping is None:
        _fail(SwapQuoteErrorCode.STATE_STALE)
    return _Header(
        number=_parse_hex_quantity(mapping.get("number"), SwapQuoteErrorCode.STATE_STALE),
        block_hash=_parse_hex_bytes(mapping.get("hash"), 32, SwapQuoteErrorCode.STATE_STALE),
        timestamp=_parse_hex_quantity(mapping.get("timestamp"), SwapQuoteErrorCode.STATE_STALE),
    )


def _assert_chain_id(value: object, chain_id: str) -> None:
    network = _parse_hex_quantity(value, SwapQuoteErrorCode.CHAIN_MISMATCH)
    expected = _EVM_NETWORK_IDS.get(chain_id)
    if expected is None or network != expected:
        _fail(SwapQuoteErrorCode.CHAIN_MISMATCH)


def _rpc_selector(block_hash: str) -> dict[str, object]:
    return {"blockHash": block_hash, "requireCanonical": True}


def _abi_call(to: str, data: str) -> dict[str, object]:
    return {"to": to, "data": data}


def _encode_address_argument(address: str) -> str:
    if _EVM_ADDRESS.fullmatch(address) is None:
        _fail(SwapQuoteErrorCode.INVALID_POOL_STATE)
    return address[2:].lower().rjust(64, "0")


async def _rpc_request(
    transport: HttpJsonRpcTransport,
    method: str,
    params: list[object],
    options: RequestOptions,
) -> object:
    if options.cancel_event is not None and options.cancel_event.is_set():
        raise ErpcAbortedError()
    return await transport.request(
        method,
        cast(JsonRpcParams, params),
        options,
    )
