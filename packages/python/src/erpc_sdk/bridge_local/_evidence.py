"""What the source chain says about the accounts and programs of a build."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import cast

from .._base58 import _base58_encode
from ..bridge._errors import BridgeError, BridgeErrorCode, _fail
from ..bridge._request import (
    ETHEREUM_CHAIN_ID,
    ETHEREUM_FORWARDER,
    MAX_SAFE_INTEGER,
    UINT64_MAX,
)
from ..types import RequestOptions
from ._address import _canonical_solana_address, _normalize_evm_address
from ._encoding import _base64_decode_local, _hex_to_bytes, _keccak_hex, _local_invalid, _sha256_hex
from ._evidence_rpc import _rpc_call, _rpc_endpoint
from ._route import _LocalCapability
from ._swap_bounds import (
    _read_account_starts,
    _read_chainlink_price,
    _read_pyth_price,
    _read_wallet,
    _swap_read_addresses,
    _WalletBefore,
)
from ._types import (
    ETHEREUM_EURO_PRICE_FEED,
    HEX_BYTES_RE,
    MAX_LOOKUP_TABLE_ADDRESSES,
    MAX_LOOKUP_TABLES,
    SOLANA_ACCOUNT_READ_BYTES,
    SOLANA_ADDRESS_LOOKUP_TABLE_OWNER,
    SOLANA_MAINNET_GENESIS_HASH,
    SOLANA_MAYAN_LOOKUP_TABLE,
    LocalRuntime,
    MayanSwiftV2LocalEvmRpcCode,
    MayanSwiftV2LocalSourceRpcEvidence,
    MayanSwiftV2LocalSourceSwapInstruction,
    MayanSwiftV2SourceSwapPlan,
    _LocalValidationError,
)


@dataclass(frozen=True, slots=True)
class _LocalLookupTable:
    address: str
    addresses: list[str]
    data: bytes


@dataclass(frozen=True, slots=True)
class _SourceRpcResult:
    evidence: MayanSwiftV2LocalSourceRpcEvidence
    lookup_tables: list[_LocalLookupTable]
    recent_blockhash: str | None
    # US dollars for one EURC, with eight decimals, when the build has to compare with it.
    price: int | None = None
    # What the wallet holds before a swap on Solana.
    wallet: _WalletBefore | None = None


def _parse_rpc_account(value: object) -> tuple[bytes, str]:
    if not isinstance(value, Mapping):
        _local_invalid()
    account = cast(Mapping[str, object], value)
    data = account.get("data")
    owner = account.get("owner")
    if (
        account.get("executable") is not False
        or not isinstance(data, list)
        or len(data) != 2
        or not isinstance(data[0], str)
        or data[1] != "base64"
        or not isinstance(owner, str)
    ):
        _local_invalid()
    raw = _base64_decode_local(data[0], 16_384)
    return raw, _canonical_solana_address(owner)


def _decode_lookup_table(
    address: str,
    data: bytes,
    owner: str,
    account_context_slot: int,
) -> _LocalLookupTable:
    if (
        owner != SOLANA_ADDRESS_LOOKUP_TABLE_OWNER
        or len(data) < 56
        or (len(data) - 56) % 32 != 0
        or data[0:4] != b"\x01\x00\x00\x00"
    ):
        _local_invalid()
    deactivation_slot = int.from_bytes(data[4:12], "little")
    last_extended_slot = int.from_bytes(data[12:20], "little")
    last_extended_start_index = data[20]
    authority_option = data[21]
    address_count = (len(data) - 56) // 32
    if (
        authority_option > 1
        or any(data[54:56])
        or (authority_option == 0 and any(data[22:54]))
        or address_count > MAX_LOOKUP_TABLE_ADDRESSES
    ):
        _local_invalid()
    if deactivation_slot != UINT64_MAX:
        _local_invalid()
    if last_extended_slot > account_context_slot:
        _local_invalid()
    if last_extended_start_index > address_count:
        _local_invalid()
    active_count = address_count
    if last_extended_slot == account_context_slot:
        active_count = last_extended_start_index
    if active_count > address_count:
        _local_invalid()
    addresses = [
        _base58_encode(data[offset : offset + 32])
        for offset in range(56, 56 + active_count * 32, 32)
    ]
    return _LocalLookupTable(address, addresses, data)


def _account_values(
    result: object, addresses: list[str], minimum_slot: int
) -> tuple[int, list[object]]:
    """The slot of a `getMultipleAccounts` answer, and its values, one for each address."""
    if not isinstance(result, Mapping):
        _local_invalid()
    context = result.get("context")
    values = result.get("value")
    if not isinstance(context, Mapping) or not isinstance(values, list):
        _local_invalid()
    slot = context.get("slot")
    if (
        isinstance(slot, bool)
        or not isinstance(slot, int)
        or slot < minimum_slot
        or slot > MAX_SAFE_INTEGER
        or len(values) != len(addresses)
    ):
        _local_invalid()
    return slot, values


async def _fetch_source_rpc(
    route: _LocalCapability,
    plan: MayanSwiftV2SourceSwapPlan,
    amount_in: int,
    with_price: bool,
    runtime: LocalRuntime,
    options: RequestOptions,
) -> _SourceRpcResult:
    result: _SourceRpcResult | None = None
    failure_code: BridgeErrorCode | None = None
    failure_status: int | None = None
    failure_reason: str | None = None
    price: int | None = None
    try:
        endpoint = _rpc_endpoint(runtime, route)
        if route.source_chain_id == ETHEREUM_CHAIN_ID:
            chain_id = await _rpc_call(runtime, endpoint, "eth_chainId", [], options)
            if not isinstance(chain_id, str) or chain_id.lower() != "0x1":
                _local_invalid()
            addresses = [ETHEREUM_FORWARDER, route.swift_contract]
            source_swap = cast(Mapping[str, object], plan["sourceSwap"])
            if source_swap.get("kind") == "evm-router":
                addresses.append(cast(str, source_swap["routerAddress"]))
            code: list[MayanSwiftV2LocalEvmRpcCode] = []
            for address in addresses:
                bytecode = await _rpc_call(
                    runtime,
                    endpoint,
                    "eth_getCode",
                    [address, "latest"],
                    options,
                )
                if (
                    not isinstance(bytecode, str)
                    or HEX_BYTES_RE.fullmatch(bytecode) is None
                    or bytecode == "0x"
                ):
                    _local_invalid()
                code.append(
                    {
                        "address": _normalize_evm_address(address),
                        "keccak256": "0x" + _keccak_hex(_hex_to_bytes(bytecode)),
                    }
                )
            if with_price and source_swap.get("kind") == "evm-router":
                price = _read_chainlink_price(
                    await _rpc_call(
                        runtime,
                        endpoint,
                        "eth_call",
                        [{"to": ETHEREUM_EURO_PRICE_FEED, "data": "0xfeaf968c"}, "latest"],
                        options,
                    )
                )
            result = _SourceRpcResult(
                evidence={"kind": "evm", "rpcChainId": "0x1", "code": code},
                lookup_tables=[],
                recent_blockhash=None,
                price=price,
            )
        else:
            genesis_hash = await _rpc_call(runtime, endpoint, "getGenesisHash", [], options)
            if genesis_hash != SOLANA_MAINNET_GENESIS_HASH:
                _local_invalid()
            blockhash_result = await _rpc_call(
                runtime,
                endpoint,
                "getLatestBlockhash",
                [{"commitment": "confirmed"}],
                options,
            )
            if not isinstance(blockhash_result, Mapping):
                _local_invalid()
            blockhash_wrapper = cast(Mapping[str, object], blockhash_result)
            blockhash_context = blockhash_wrapper.get("context")
            blockhash_value = blockhash_wrapper.get("value")
            if not isinstance(blockhash_context, Mapping) or not isinstance(
                blockhash_value, Mapping
            ):
                _local_invalid()
            blockhash_slot = blockhash_context.get("slot")
            recent_blockhash = blockhash_value.get("blockhash")
            last_valid_block_height = blockhash_value.get("lastValidBlockHeight")
            if (
                isinstance(blockhash_slot, bool)
                or not isinstance(blockhash_slot, int)
                or blockhash_slot < 0
                or blockhash_slot > MAX_SAFE_INTEGER
                or not isinstance(recent_blockhash, str)
                or not isinstance(last_valid_block_height, int)
                or isinstance(last_valid_block_height, bool)
                or last_valid_block_height < 0
                or last_valid_block_height > MAX_SAFE_INTEGER
            ):
                _local_invalid()
            _canonical_solana_address(recent_blockhash)
            source_swap = cast(Mapping[str, object], plan["sourceSwap"])
            provider_alts = (
                cast(list[str], source_swap["addressLookupTableAddresses"])
                if source_swap.get("kind") == "solana-jupiter-v6"
                else []
            )
            alt_addresses = list(dict.fromkeys([SOLANA_MAYAN_LOOKUP_TABLE, *provider_alts]))
            if len(alt_addresses) > MAX_LOOKUP_TABLES:
                _local_invalid()
            accounts_result = await _rpc_call(
                runtime,
                endpoint,
                "getMultipleAccounts",
                [
                    alt_addresses,
                    {
                        "encoding": "base64",
                        "commitment": "confirmed",
                        "minContextSlot": blockhash_slot,
                    },
                ],
                options,
            )
            account_slot, table_accounts = _account_values(
                accounts_result, alt_addresses, blockhash_slot
            )
            lookup_tables: list[_LocalLookupTable] = []
            for address, account_value in zip(alt_addresses, table_accounts, strict=True):
                data, owner = _parse_rpc_account(account_value)
                lookup_tables.append(
                    _decode_lookup_table(address, data, owner, account_slot)
                )
            wallet: _WalletBefore | None = None
            if source_swap.get("kind") == "solana-jupiter-v6":
                swap = cast(
                    list[MayanSwiftV2LocalSourceSwapInstruction], source_swap["instructions"]
                )[-1]
                addresses = _swap_read_addresses(route, plan["swapperAddress"], swap)
                swap_result = await _rpc_call(
                    runtime,
                    endpoint,
                    "getMultipleAccounts",
                    [
                        addresses,
                        {
                            "encoding": "base64",
                            "commitment": "confirmed",
                            "dataSlice": {"offset": 0, "length": SOLANA_ACCOUNT_READ_BYTES},
                            "minContextSlot": blockhash_slot,
                        },
                    ],
                    options,
                )
                _, swap_accounts = _account_values(swap_result, addresses, blockhash_slot)
                accounts = _read_account_starts(addresses, swap_accounts)
                wallet = _read_wallet(route, plan["swapperAddress"], amount_in, accounts)
                if with_price:
                    price = _read_pyth_price(accounts)
            result = _SourceRpcResult(
                evidence={
                    "kind": "solana",
                    "genesisHash": genesis_hash,
                    "blockhashContextSlot": str(blockhash_slot),
                    "accountContextSlot": str(account_slot),
                    "recentBlockhash": recent_blockhash,
                    "lastValidBlockHeight": str(last_valid_block_height),
                    "lookupTables": [
                        {"address": table.address, "dataSha256": _sha256_hex(table.data)}
                        for table in lookup_tables
                    ],
                },
                lookup_tables=lookup_tables,
                recent_blockhash=recent_blockhash,
                price=price,
                wallet=wallet,
            )
    except BridgeError as error:
        failure_code = error.code
        failure_status = error.status
    except _LocalValidationError as error:
        # With a reason, the answer is valid, and the build is refused for what it says.
        failure_reason = error.reason
        failure_code = (
            BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE
            if failure_reason is None
            else BridgeErrorCode.LOCAL_BUILD_INVALID
        )
    except Exception:
        failure_code = BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE
    if failure_code is not None:
        _fail(failure_code, failure_status, failure_reason)
    assert result is not None
    return result
