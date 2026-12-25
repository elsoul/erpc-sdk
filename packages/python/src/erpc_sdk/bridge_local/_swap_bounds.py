"""Bounds what a source swap can do, whatever its route is.

That is the least USDC against an independent price, and what a Solana wallet must still hold at
the end of the transaction.
"""

from __future__ import annotations

import base64
import re
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TypeAlias, cast

from ..bridge._request import MAX_SAFE_INTEGER
from ._address import (
    _associated_token_address,
    _base58_decode_local,
    _canonical_solana_address,
    _uint64,
)
from ._encoding import _base64_decode_local, _local_invalid, _write_uint64_le
from ._route import _LocalCapability
from ._types import (
    ETHEREUM_PRICE_MAX_AGE_SECONDS,
    PRICE_ALLOWANCE_BPS,
    SOLANA_ACCOUNT_READ_BYTES,
    SOLANA_EURC_PRICE_ACCOUNT,
    SOLANA_EURC_PRICE_FEED,
    SOLANA_LAMPORT_BUDGET,
    SOLANA_LIGHTHOUSE_PROGRAM,
    SOLANA_PRICE_MAX_AGE_SECONDS,
    SOLANA_PYTH_RECEIVER_PROGRAM,
    SOLANA_ROUTE_PROGRAMS,
    SOLANA_SYSTEM_PROGRAM,
    SOLANA_TOKEN_PROGRAM,
    MayanSwiftV2LocalSourceSwapInstruction,
)


def _check_minimum(
    quote: Mapping[str, object], minimum_intermediate_amount: str, price: int
) -> None:
    """Refuse a quote whose least USDC is too far below the price: an order is sure of no more."""
    share = 10_000 - cast(int, quote["slippageBps"]) - PRICE_ALLOWANCE_BPS
    wanted = _uint64(quote["amountIn"], positive=True) * price * share
    if _uint64(minimum_intermediate_amount, positive=True) * 10**8 * 10**4 < wanted:
        _local_invalid("minimum-too-low")


def _fresh_price(value: int, published_at: int, maximum_age_seconds: int) -> int:
    """A price in US dollars, with eight decimals. It is of no use when it is too old."""
    if value <= 0 or published_at < int(time.time()) - maximum_age_seconds:
        _local_invalid("price-unavailable")
    return value


def _read_chainlink_price(answer: object) -> int:
    """Read the answer of `latestRoundData()`: its second word is the price, its fourth the time."""
    if not isinstance(answer, str) or re.fullmatch(r"0x[0-9a-fA-F]{320}", answer) is None:
        _local_invalid("price-unavailable")
    data = bytes.fromhex(answer[2:])
    value = int.from_bytes(data[32:64], "big")
    published_at = int.from_bytes(data[96:128], "big")
    # Both fit into 63 bits. A negative price does not.
    if value >> 63 or published_at >> 63:
        _local_invalid("price-unavailable")
    return _fresh_price(value, published_at, ETHEREUM_PRICE_MAX_AGE_SECONDS)


@dataclass(frozen=True, slots=True)
class _AccountStart:
    data: bytes
    owner: str
    executable: bool
    lamports: int


# The start of each account by its address, or None when there is no account.
_AccountStarts: TypeAlias = Mapping[str, _AccountStart | None]


def _swap_read_addresses(
    route: _LocalCapability, wallet: str, swap: MayanSwiftV2LocalSourceSwapInstruction
) -> list[str]:
    """The accounts to read: the wallet, its two token accounts, the price, and the route."""
    return list(
        dict.fromkeys(
            [
                wallet,
                _associated_token_address(wallet, route.source_token_address, False),
                _associated_token_address(wallet, route.source_usdc_address, False),
                SOLANA_EURC_PRICE_ACCOUNT,
                *(account["pubkey"] for account in swap["accounts"]),
            ]
        )
    )


def _read_account_start(value: object) -> _AccountStart | None:
    if value is None:
        return None
    if not isinstance(value, Mapping):
        _local_invalid()
    data = value.get("data")
    executable = value.get("executable")
    lamports = value.get("lamports")
    if (
        not isinstance(data, list)
        or len(data) != 2
        or data[1] != "base64"
        or not isinstance(executable, bool)
        or isinstance(lamports, bool)
        or not isinstance(lamports, int)
        or not 0 <= lamports <= MAX_SAFE_INTEGER
    ):
        _local_invalid()
    return _AccountStart(
        data=_base64_decode_local(data[0], SOLANA_ACCOUNT_READ_BYTES),
        owner=_canonical_solana_address(value.get("owner")),
        executable=executable,
        lamports=lamports,
    )


def _read_account_starts(addresses: Sequence[str], values: Sequence[object]) -> _AccountStarts:
    return {
        address: _read_account_start(value)
        for address, value in zip(addresses, values, strict=True)
    }


def _read_pyth_price(accounts: _AccountStarts) -> int:
    """Read a `PriceUpdateV2` account: checked in full, for EURC / USD, with eight decimals."""
    account = accounts[SOLANA_EURC_PRICE_ACCOUNT]
    if (
        account is None
        or account.owner != SOLANA_PYTH_RECEIVER_PROGRAM
        or len(account.data) < 101
        or account.data[0:8].hex() != "22f123639d7ef4cd"
        or account.data[40] != 1
        or account.data[41:73].hex() != SOLANA_EURC_PRICE_FEED
        or int.from_bytes(account.data[89:93], "little", signed=True) != -8
    ):
        _local_invalid("price-unavailable")
    return _fresh_price(
        int.from_bytes(account.data[73:81], "little", signed=True),
        int.from_bytes(account.data[93:101], "little", signed=True),
        SOLANA_PRICE_MAX_AGE_SECONDS,
    )


def _read_token_amount(account: _AccountStart | None, mint: str, wallet: str) -> int:
    if account is None:
        return 0
    data = account.data
    if (
        account.owner != SOLANA_TOKEN_PROGRAM
        or len(data) != 165
        or data[0:32] != _base58_decode_local(mint)
        or data[32:64] != _base58_decode_local(wallet)
        or data[108] != 1
        # The comparisons at the end would fail for a delegate or a close authority.
        or any(data[72:76])
        or any(data[129:133])
    ):
        _local_invalid("wallet-not-supported")
    return int.from_bytes(data[64:72], "little")


@dataclass(frozen=True, slots=True)
class _WalletBefore:
    """What the wallet holds before the swap."""

    lamports: int
    source_amount: int
    usdc_amount: int


def _read_wallet(
    route: _LocalCapability, wallet: str, amount_in: int, accounts: _AccountStarts
) -> _WalletBefore:
    """Check the accounts of a route, and read what the wallet holds.

    The programs of a route get the wallet's signature. So a route may name only the reviewed
    programs, and no other account of the wallet: no comparison at the end would see what happens
    there.
    """
    source_account = _associated_token_address(wallet, route.source_token_address, False)
    usdc_account = _associated_token_address(wallet, route.source_usdc_address, False)
    wallet_bytes = _base58_decode_local(wallet)
    for address, account in accounts.items():
        if account is None or address in (wallet, source_account, usdc_account):
            continue
        allowed = (
            address in SOLANA_ROUTE_PROGRAMS
            if account.executable
            else wallet_bytes not in account.data
        )
        if not allowed:
            _local_invalid("route-not-supported")
    own = accounts[wallet]
    if own is None:
        _local_invalid("insufficient-balance")
    if own.owner != SOLANA_SYSTEM_PROGRAM or own.data:
        _local_invalid("wallet-not-supported")
    source_amount = _read_token_amount(
        accounts[source_account], route.source_token_address, wallet
    )
    usdc_amount = _read_token_amount(accounts[usdc_account], route.source_usdc_address, wallet)
    if source_amount < amount_in:
        _local_invalid("insufficient-balance")
    return _WalletBefore(own.lamports, source_amount, usdc_amount)


def _compare_account(account: str, data: bytes) -> MayanSwiftV2LocalSourceSwapInstruction:
    return {
        "programId": SOLANA_LIGHTHOUSE_PROGRAM,
        "accounts": [{"pubkey": account, "isSigner": False, "isWritable": False}],
        "dataBase64": base64.b64encode(data).decode("ascii"),
    }


def _make_wallet_checks(
    route: _LocalCapability, wallet: str, before: _WalletBefore, amount_in: int
) -> list[MayanSwiftV2LocalSourceSwapInstruction]:
    """The last instructions of the transaction. They only compare.

    The whole transaction fails when the wallet then holds less than it should, when somebody else
    owns, may spend from or may close one of its two token accounts, or when the wallet is no
    plain account any more.
    """

    def holds(mint: str, amount: int) -> MayanSwiftV2LocalSourceSwapInstruction:
        # Four facts: the amount or more, no delegate, no close authority, and the owner of its
        # address.
        return _compare_account(
            _associated_token_address(wallet, mint, False),
            bytes((10, 0, 4, 2)) + _write_uint64_le(amount) + bytes((4, 3, 0, 0, 7, 0, 0, 8)),
        )

    lamports = max(before.lamports - SOLANA_LAMPORT_BUDGET, 0)
    return [
        holds(route.source_token_address, before.source_amount - amount_in),
        holds(route.source_usdc_address, before.usdc_amount),
        # Three facts: the lamports or more, no data, and the System program as the owner.
        _compare_account(
            wallet,
            bytes((6, 0, 3, 0))
            + _write_uint64_le(lamports)
            + bytes((4, 1))
            + _write_uint64_le(0)
            + bytes((0, 3, 0, 0)),
        ),
    ]
