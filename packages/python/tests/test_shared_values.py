"""The edges of the encoders and the readers that several parts of the package share."""

from __future__ import annotations

from contextlib import nullcontext
from typing import Any

import pytest

from erpc_sdk import (
    BridgeError,
    BridgeErrorCode,
    ErpcInvalidResponseError,
    SwapExecutionError,
    SwapExecutionErrorCode,
    SwapQuoteError,
    SwapQuoteErrorCode,
    find_token_deployment_by_address,
)
from erpc_sdk._base58 import _base58_encode
from erpc_sdk._sui_proto import decode_balance_response
from erpc_sdk.bridge._capabilities import _catalog_token_matches
from erpc_sdk.bridge._wire import _base58_decode
from erpc_sdk.bridge_local._route import _assert_catalog_token, _exact_decimal_units
from erpc_sdk.bridge_local._types import _LocalValidationError
from erpc_sdk.swap._abi import (
    _address_word,
    _parse_decimal_quantity,
    _parse_hex_bytes,
    _uint_word,
)
from erpc_sdk.swap._execution import _execution_uint_array_of_two

UINT64_MAX = 2**64 - 1
UINT256_MAX = 2**256 - 1


@pytest.mark.parametrize(
    ("raw", "text"),
    [
        (b"", ""),
        (b"\0", "1"),
        (b"\0\0\1", "112"),
        (b"\x39", "z"),
        (b"\x3a", "21"),
        (b"hello world", "StV1DL6CwTryKyV"),
        (bytes(32), "1" * 32),
        (b"\xff" * 32, "JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG"),
    ],
)
def test_base58_keeps_every_leading_zero(raw: bytes, text: str) -> None:
    assert _base58_encode(raw) == text
    if raw:
        assert _base58_decode(text, len(raw), BridgeErrorCode.BUILD_INVALID) == raw


@pytest.mark.parametrize(
    "text",
    ["", "1" * 31, "1" * 33, "z" * 44, "1" * 31 + "0", "1" * 31 + "l", "1" * 31 + " ", None, 1],
)
def test_text_that_is_not_the_base58_of_32_bytes_is_refused(text: Any) -> None:
    with pytest.raises(BridgeError) as caught:
        _base58_decode(text, 32, BridgeErrorCode.BUILD_INVALID)
    assert caught.value.code is BridgeErrorCode.BUILD_INVALID


@pytest.mark.parametrize(
    ("value", "units"),
    [
        ("1", 1_000_000),
        ("1.5", 1_500_000),
        ("0.000001", 1),
        ("0.0000019", 1),
        ("18446744073709.551615", UINT64_MAX),
        ("18446744073709.551616", None),
        ("0", None),
        ("0.0000009", None),
        ("01", None),
        ("1.", None),
        ("-1", None),
        ("1e6", None),
    ],
)
def test_a_decimal_amount_becomes_whole_units(value: str, units: int | None) -> None:
    if units is not None:
        assert _exact_decimal_units(value) == units
        return
    with pytest.raises(_LocalValidationError):
        _exact_decimal_units(value)


ETHEREUM = "eip155:1"
SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"
USDC = {
    ETHEREUM: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
    SOLANA: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
}
ETHEREUM_WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"
RETIRED_EURT = "0xc581b735a1688071a1746c968e0798d642ede491"


@pytest.mark.parametrize(
    ("chain", "token", "claimed", "standard", "matches"),
    [
        (ETHEREUM, USDC[ETHEREUM], USDC[ETHEREUM], "erc20", True),
        (ETHEREUM, USDC[ETHEREUM], USDC[ETHEREUM].upper(), "erc20", True),
        (ETHEREUM, USDC[ETHEREUM], ETHEREUM_WETH, "erc20", False),
        (ETHEREUM, USDC[ETHEREUM], USDC[ETHEREUM], "spl-token", False),
        (SOLANA, USDC[SOLANA], USDC[SOLANA], "spl-token", True),
        (SOLANA, USDC[SOLANA], USDC[SOLANA].lower(), "spl-token", False),
        # The bridge moves tokens of six decimals only.
        (ETHEREUM, ETHEREUM_WETH, ETHEREUM_WETH, "erc20", False),
        (ETHEREUM, RETIRED_EURT, RETIRED_EURT, "erc20", False),
    ],
)
def test_a_token_of_a_route_is_the_one_in_the_catalog(
    chain: Any, token: str, claimed: str, standard: str, matches: bool
) -> None:
    deployment = find_token_deployment_by_address(chain, token)
    assert deployment is not None
    found = _catalog_token_matches(deployment.deployment_id, chain, claimed, standard)
    assert found is matches
    assert not _catalog_token_matches("deployment-none", chain, claimed, standard)
    with nullcontext() if matches else pytest.raises(_LocalValidationError):
        _assert_catalog_token(deployment.deployment_id, chain, claimed, standard)


QUOTE = SwapQuoteErrorCode.INVALID_POOL_STATE
EXECUTION = SwapExecutionErrorCode.INVALID_SIMULATION


def _word(value: int) -> str:
    return f"0x{value:064X}"


@pytest.mark.parametrize(
    ("value", "size", "result"),
    [
        ("0x", None, "0x"),
        ("0xAbCd", None, "0xabcd"),
        ("0xAbCd", 2, "0xabcd"),
        ("0xAbCd", 1, None),
        ("0xAbCd", 3, None),
        ("0xabc", None, None),
        ("0Xabcd", None, None),
        ("abcd", None, None),
        ("0xabcg", None, None),
        (None, None, None),
    ],
)
def test_hex_bytes_come_back_in_lower_case(value: Any, size: int | None, result: str) -> None:
    if result is not None:
        assert _parse_hex_bytes(value, size) == result
        return
    with pytest.raises(SwapQuoteError) as quote:
        _parse_hex_bytes(value, size)
    assert quote.value.code is QUOTE
    with pytest.raises(SwapExecutionError) as execution:
        _parse_hex_bytes(value, size, EXECUTION)
    assert execution.value.code is EXECUTION


def test_an_address_word_starts_with_twelve_empty_bytes() -> None:
    address = 0xABCDEF << 136
    assert _address_word(_word(address)) == f"0x{address:040x}"
    for value in (1 << 160, 1 << 255):
        with pytest.raises(SwapQuoteError):
            _address_word(_word(value))
        with pytest.raises(SwapExecutionError):
            _address_word(_word(value), EXECUTION)


def test_a_number_word_may_be_as_large_as_its_maximum() -> None:
    assert _uint_word(_word(UINT256_MAX)) == UINT256_MAX
    assert _uint_word(_word(7), 7, EXECUTION) == 7
    with pytest.raises(SwapQuoteError):
        _uint_word(_word(8), 7)
    with pytest.raises(SwapExecutionError):
        _uint_word(_word(8), 7, EXECUTION)


@pytest.mark.parametrize(
    ("value", "minimum", "result"),
    [
        ("0", 0, 0),
        ("1", 1, 1),
        (str(UINT256_MAX), 0, UINT256_MAX),
        ("0", 1, None),
        (str(UINT256_MAX + 1), 0, None),
        ("1" * 5_000, 0, None),
        ("01", 0, None),
        ("+1", 0, None),
        ("1 ", 0, None),
        ("\u0661", 0, None),
        ("", 0, None),
        (1, 0, None),
    ],
)
def test_a_decimal_quantity_is_a_plain_uint256(
    value: Any, minimum: int, result: int | None
) -> None:
    if result is not None:
        assert _parse_decimal_quantity(value, QUOTE, minimum) == result
        return
    with pytest.raises(SwapQuoteError):
        _parse_decimal_quantity(value, QUOTE, minimum)
    with pytest.raises(SwapExecutionError):
        _parse_decimal_quantity(value, EXECUTION, minimum)


def test_the_amounts_of_a_swap_are_an_array_of_exactly_two() -> None:
    def answer(*words: int) -> str:
        return "0x" + "".join(f"{word:064x}" for word in words)

    assert _execution_uint_array_of_two(answer(32, 2, 5, UINT256_MAX)) == (5, UINT256_MAX)
    for words in ((64, 2, 5, 6), (32, 3, 5, 6), (32, 1, 5, 6), (32, 2, 5), (32, 2, 5, 6, 7)):
        with pytest.raises(SwapExecutionError) as caught:
            _execution_uint_array_of_two(answer(*words))
        assert caught.value.code is EXECUTION


def test_a_sui_balance_without_its_coin_is_refused() -> None:
    assert decode_balance_response(b"\x0a\x07\x0a\x01c\x18\x05\x20\x05").coin_type == "c"
    with pytest.raises(ErpcInvalidResponseError):
        decode_balance_response(b"\x0a\x04\x18\x05\x20\x05")
