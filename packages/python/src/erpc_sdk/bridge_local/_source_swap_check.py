"""Check the Solana instructions of a fetched source swap."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import cast

from ..bridge._request import SOLANA_JUPITER_V6
from ._address import _associated_token_address, _canonical_solana_address, _uint64
from ._encoding import _base64_decode_local, _local_invalid
from ._route import _LocalCapability, _raw_address_equals
from ._types import (
    MAX_SOLANA_SWAP_ACCOUNTS,
    SOLANA_ANCHOR_EVENT_AUTHORITY,
    SOLANA_ASSOCIATED_TOKEN_PROGRAM,
    SOLANA_COMPUTE_BUDGET_PROGRAM,
    SOLANA_RAYDIUM_CLMM_POOL,
    SOLANA_RAYDIUM_CLMM_PROGRAM,
    SOLANA_RAYDIUM_CONFIG,
    SOLANA_RAYDIUM_JUPITER_REMAINING,
    SOLANA_RAYDIUM_OBSERVATION,
    SOLANA_RAYDIUM_ORACLE,
    SOLANA_RAYDIUM_REMAINING,
    SOLANA_RAYDIUM_TICK_ARRAY_0,
    SOLANA_RAYDIUM_TICK_ARRAY_1,
    SOLANA_RAYDIUM_TICK_ARRAY_2,
    SOLANA_RAYDIUM_TICK_ARRAY_3,
    SOLANA_ROUTE_V2_DISCRIMINATOR,
    SOLANA_ROUTE_V2_RAYDIUM_TAIL,
    SOLANA_ROUTE_V2_WHIRLPOOL_TAIL,
    SOLANA_SYSTEM_PROGRAM,
    SOLANA_TOKEN_PROGRAM,
    SOLANA_WHIRLPOOL_ORACLE,
    SOLANA_WHIRLPOOL_POOL,
    SOLANA_WHIRLPOOL_PROGRAM,
    SOLANA_WHIRLPOOL_REMAINING,
    SOLANA_WHIRLPOOL_REWARD_VAULT,
    SOLANA_WHIRLPOOL_TICK_ARRAY_0,
    SOLANA_WHIRLPOOL_TICK_ARRAY_1,
    SOLANA_WHIRLPOOL_TICK_ARRAY_2,
    MayanSwiftV2LocalSourceSwapInstruction,
    MayanSwiftV2LocalSourceSwapInstructionAccount,
)


def _instruction_from_raw(value: object) -> MayanSwiftV2LocalSourceSwapInstruction:
    if not isinstance(value, Mapping):
        _local_invalid()
    source = cast(Mapping[str, object], value)
    if set(source) != {"accounts", "data", "programId"}:
        _local_invalid()
    program_id = _canonical_solana_address(source.get("programId"))
    raw_accounts = source.get("accounts")
    if not isinstance(raw_accounts, list) or len(raw_accounts) > MAX_SOLANA_SWAP_ACCOUNTS:
        _local_invalid()
    accounts: list[MayanSwiftV2LocalSourceSwapInstructionAccount] = []
    for raw_account in raw_accounts:
        if not isinstance(raw_account, Mapping):
            _local_invalid()
        account = cast(Mapping[str, object], raw_account)
        if set(account) != {"isSigner", "isWritable", "pubkey"}:
            _local_invalid()
        if not isinstance(account.get("isSigner"), bool) or not isinstance(
            account.get("isWritable"), bool
        ):
            _local_invalid()
        accounts.append(
            {
                "pubkey": _canonical_solana_address(account.get("pubkey")),
                "isSigner": cast(bool, account["isSigner"]),
                "isWritable": cast(bool, account["isWritable"]),
            }
        )
    data = source.get("data")
    _base64_decode_local(data)
    return {"programId": program_id, "accounts": accounts, "dataBase64": cast(str, data)}


def _encode_instruction_data(value: str) -> bytes:
    return _base64_decode_local(value)


def _account_at(
    instruction: MayanSwiftV2LocalSourceSwapInstruction, index: int
) -> MayanSwiftV2LocalSourceSwapInstructionAccount:
    try:
        return instruction["accounts"][index]
    except (IndexError, KeyError):
        _local_invalid()


def _assert_account(
    account: MayanSwiftV2LocalSourceSwapInstructionAccount,
    pubkey: str,
    signer: bool,
    writable: bool,
) -> None:
    if (
        account.get("pubkey") != pubkey
        or account.get("isSigner") is not signer
        or account.get("isWritable") is not writable
    ):
        _local_invalid()


def _validate_compute_instructions(
    instructions: Sequence[MayanSwiftV2LocalSourceSwapInstruction],
) -> None:
    if len(instructions) > 2:
        _local_invalid()
    tags: set[int] = set()
    for instruction in instructions:
        if instruction["programId"] != SOLANA_COMPUTE_BUDGET_PROGRAM or instruction["accounts"]:
            _local_invalid()
        data = _encode_instruction_data(instruction["dataBase64"])
        if not data:
            _local_invalid()
        tag = data[0]
        if tag not in (2, 3) or tag in tags:
            _local_invalid()
        tags.add(tag)
        if tag == 2:
            if len(data) != 5 or int.from_bytes(data[1:], "little") > 1_400_000:
                _local_invalid()
        elif len(data) != 9 or int.from_bytes(data[1:], "little") > 100_000:
            _local_invalid()


def _validate_ata_setup(
    instructions: Sequence[MayanSwiftV2LocalSourceSwapInstruction],
    swapper_address: str,
    state_address: str,
    source_usdc_address: str,
) -> None:
    if not instructions or len(instructions) > 2:
        _local_invalid()
    owners: set[str] = set()
    for instruction in instructions:
        if (
            instruction["programId"] != SOLANA_ASSOCIATED_TOKEN_PROGRAM
            or len(instruction["accounts"]) != 6
        ):
            _local_invalid()
        _assert_account(_account_at(instruction, 0), swapper_address, True, True)
        owner = _account_at(instruction, 2)["pubkey"]
        if owner not in {swapper_address, state_address} or owner in owners:
            _local_invalid()
        owners.add(owner)
        _assert_account(_account_at(instruction, 2), owner, False, False)
        expected_ata = _associated_token_address(
            owner, source_usdc_address, owner == state_address
        )
        _assert_account(_account_at(instruction, 1), expected_ata, False, True)
        _assert_account(_account_at(instruction, 3), source_usdc_address, False, False)
        _assert_account(_account_at(instruction, 4), SOLANA_SYSTEM_PROGRAM, False, False)
        _assert_account(_account_at(instruction, 5), SOLANA_TOKEN_PROGRAM, False, False)
        data = _encode_instruction_data(instruction["dataBase64"])
        if data not in (b"", b"\x01"):
            _local_invalid()
    if state_address not in owners:
        _local_invalid()


def _validate_jupiter_instruction(
    instruction: MayanSwiftV2LocalSourceSwapInstruction,
    route: _LocalCapability,
    quote: Mapping[str, object],
    state_token_account: str,
    swapper_address: str,
    minimum_intermediate_amount: str,
    source_swap_raw: Mapping[str, object],
) -> None:
    if (
        instruction["programId"] != SOLANA_JUPITER_V6
        or not 8 <= len(instruction["accounts"]) <= MAX_SOLANA_SWAP_ACCOUNTS
    ):
        _local_invalid()
    data = _encode_instruction_data(instruction["dataBase64"])
    if data[:8].hex() != SOLANA_ROUTE_V2_DISCRIMINATOR:
        _local_invalid()
    quote_response_value = source_swap_raw.get("quoteResponse")
    if not isinstance(quote_response_value, Mapping):
        _local_invalid()
    quote_response = cast(Mapping[str, object], quote_response_value)
    quote_response_raw_value = quote_response.get("raw")
    if not isinstance(quote_response_raw_value, Mapping):
        _local_invalid()
    quote_response_raw = cast(Mapping[str, object], quote_response_raw_value)
    route_plan = quote_response_raw.get("routePlan")
    if not isinstance(route_plan, list) or len(route_plan) != 1:
        _local_invalid()
    route_entry = route_plan[0]
    if not isinstance(route_entry, Mapping):
        _local_invalid()
    swap_info_value = cast(Mapping[str, object], route_entry).get("swapInfo")
    if not isinstance(swap_info_value, Mapping):
        _local_invalid()
    swap_info = cast(Mapping[str, object], swap_info_value)
    if (
        not _raw_address_equals(quote_response.get("inputMint"), route.source_token_address)
        or not _raw_address_equals(quote_response.get("outputMint"), route.source_usdc_address)
        or not _raw_address_equals(quote_response_raw.get("inputMint"), route.source_token_address)
        or not _raw_address_equals(quote_response_raw.get("outputMint"), route.source_usdc_address)
        or not _raw_address_equals(swap_info.get("inputMint"), route.source_token_address)
        or not _raw_address_equals(swap_info.get("outputMint"), route.source_usdc_address)
        or not isinstance(swap_info.get("inAmount"), str)
        or not isinstance(swap_info.get("outAmount"), str)
        or _uint64(swap_info["inAmount"], positive=True)
        != _uint64(cast(str, quote["amountIn"]), positive=True)
        or _uint64(swap_info["outAmount"], positive=True)
        < _uint64(minimum_intermediate_amount, positive=True)
    ):
        _local_invalid()
    label = swap_info.get("label")
    if label == "Whirlpool":
        expected_tail = SOLANA_ROUTE_V2_WHIRLPOOL_TAIL
        expected_account_count = 22
        expected_pool = SOLANA_WHIRLPOOL_POOL
    elif label == "Raydium CLMM":
        expected_tail = SOLANA_ROUTE_V2_RAYDIUM_TAIL
        expected_account_count = 25
        expected_pool = SOLANA_RAYDIUM_CLMM_POOL
    else:
        _local_invalid()
    if len(data) != 28 + len(expected_tail) // 2 or data[28:].hex() != expected_tail:
        _local_invalid()
    if len(instruction["accounts"]) != expected_account_count:
        _local_invalid()
    if swap_info.get("ammKey") != expected_pool:
        _local_invalid()
    input_amount = int.from_bytes(data[8:16], "little")
    quoted_output = int.from_bytes(data[16:24], "little")
    slippage_bps = int.from_bytes(data[24:26], "little")
    platform_bps = int.from_bytes(data[26:28], "little")
    if (
        input_amount != _uint64(cast(str, quote["amountIn"]), positive=True)
        or quoted_output < _uint64(minimum_intermediate_amount, positive=True)
        or platform_bps != 0
        or slippage_bps > 10_000
    ):
        _local_invalid()
    trader_eurc = _associated_token_address(
        swapper_address, route.source_token_address, False
    )
    trader_usdc = _associated_token_address(
        swapper_address, route.source_usdc_address, False
    )
    expected_accounts: Sequence[tuple[str, bool, bool]]
    if label == "Whirlpool":
        expected_accounts = (
            (swapper_address, True, False),
            (trader_eurc, False, True),
            (trader_usdc, False, True),
            (route.source_token_address, False, False),
            (route.source_usdc_address, False, False),
            (SOLANA_TOKEN_PROGRAM, False, False),
            (SOLANA_TOKEN_PROGRAM, False, False),
            (state_token_account, False, True),
            (SOLANA_ANCHOR_EVENT_AUTHORITY, False, False),
            (SOLANA_JUPITER_V6, False, False),
            (SOLANA_WHIRLPOOL_PROGRAM, False, False),
            (SOLANA_TOKEN_PROGRAM, False, False),
            (swapper_address, False, False),
            (SOLANA_WHIRLPOOL_POOL, False, True),
            (trader_usdc, False, True),
            (SOLANA_WHIRLPOOL_TICK_ARRAY_0, False, True),
            (trader_eurc, False, True),
            (SOLANA_WHIRLPOOL_TICK_ARRAY_1, False, True),
            (SOLANA_WHIRLPOOL_TICK_ARRAY_2, False, True),
            (SOLANA_WHIRLPOOL_ORACLE, False, True),
            (SOLANA_WHIRLPOOL_REWARD_VAULT, False, True),
            (SOLANA_WHIRLPOOL_REMAINING, False, False),
        )
    else:
        expected_accounts = (
            (swapper_address, True, False),
            (trader_eurc, False, True),
            (trader_usdc, False, True),
            (route.source_token_address, False, False),
            (route.source_usdc_address, False, False),
            (SOLANA_TOKEN_PROGRAM, False, False),
            (SOLANA_TOKEN_PROGRAM, False, False),
            (state_token_account, False, True),
            (SOLANA_ANCHOR_EVENT_AUTHORITY, False, False),
            (SOLANA_JUPITER_V6, False, False),
            (SOLANA_RAYDIUM_CLMM_PROGRAM, False, False),
            (swapper_address, False, False),
            (SOLANA_RAYDIUM_CONFIG, False, False),
            (SOLANA_RAYDIUM_CLMM_POOL, False, True),
            (trader_eurc, False, True),
            (trader_usdc, False, True),
            (SOLANA_RAYDIUM_OBSERVATION, False, True),
            (SOLANA_RAYDIUM_TICK_ARRAY_0, False, True),
            (SOLANA_RAYDIUM_TICK_ARRAY_1, False, True),
            (SOLANA_TOKEN_PROGRAM, False, False),
            (SOLANA_RAYDIUM_TICK_ARRAY_2, False, True),
            (SOLANA_RAYDIUM_TICK_ARRAY_3, False, True),
            (SOLANA_RAYDIUM_ORACLE, False, True),
            (SOLANA_RAYDIUM_REMAINING, False, True),
            (SOLANA_RAYDIUM_JUPITER_REMAINING, False, False),
        )
    if len(expected_accounts) != len(instruction["accounts"]):
        _local_invalid()
    for index, (pubkey, signer, writable) in enumerate(expected_accounts):
        _assert_account(_account_at(instruction, index), pubkey, signer, writable)
