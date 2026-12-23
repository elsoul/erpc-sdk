"""Solana instructions, and the unsigned v0 message made of them."""

from __future__ import annotations

import base64
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import cast

from ..bridge._request import SOLANA_SWIFT_PROGRAM
from ._address import (
    _associated_token_address,
    _base58_decode_local,
    _canonical_solana_address,
    _native_address_bytes,
    _uint64,
)
from ._encoding import (
    _concat,
    _encode_shortvec,
    _hex_to_bytes,
    _local_invalid,
    _write_uint16_le,
    _write_uint64_le,
    _zero32,
)
from ._evidence import _LocalLookupTable
from ._order import _swift_random
from ._route import _LocalCapability
from ._source_swap_check import _encode_instruction_data
from ._types import (
    MAX_LOOKUP_TABLES,
    MAX_SOLANA_TRANSACTION_BYTES,
    SOLANA_ASSOCIATED_TOKEN_PROGRAM,
    SOLANA_COMPUTE_BUDGET_PROGRAM,
    SOLANA_CPI_PROXY_PROGRAM,
    SOLANA_FEE_MANAGER_PROGRAM,
    SOLANA_INIT_ORDER_DISCRIMINATOR,
    SOLANA_SYSTEM_PROGRAM,
    SOLANA_SYSVAR_RENT,
    SOLANA_TOKEN_PROGRAM,
    MayanSwiftV2LocalSourceSwapInstruction,
    MayanSwiftV2LocalSourceSwapInstructionAccount,
)


def _wrap_in_cpi_proxy(
    instruction: MayanSwiftV2LocalSourceSwapInstruction,
) -> MayanSwiftV2LocalSourceSwapInstruction:
    return {
        "programId": SOLANA_CPI_PROXY_PROGRAM,
        "accounts": [
            {
                "pubkey": instruction["programId"],
                "isSigner": False,
                "isWritable": False,
            },
            *instruction["accounts"],
        ],
        "dataBase64": instruction["dataBase64"],
    }


def _make_ata_instruction(
    swapper_address: str,
    owner: str,
    mint: str,
    allow_owner_off_curve: bool,
) -> MayanSwiftV2LocalSourceSwapInstruction:
    return {
        "programId": SOLANA_ASSOCIATED_TOKEN_PROGRAM,
        "accounts": [
            {"pubkey": swapper_address, "isSigner": True, "isWritable": True},
            {
                "pubkey": _associated_token_address(owner, mint, allow_owner_off_curve),
                "isSigner": False,
                "isWritable": True,
            },
            {"pubkey": owner, "isSigner": False, "isWritable": False},
            {"pubkey": mint, "isSigner": False, "isWritable": False},
            {"pubkey": SOLANA_SYSTEM_PROGRAM, "isSigner": False, "isWritable": False},
            {"pubkey": SOLANA_TOKEN_PROGRAM, "isSigner": False, "isWritable": False},
            {"pubkey": SOLANA_SYSVAR_RENT, "isSigner": False, "isWritable": False},
        ],
        "dataBase64": "AQ==",
    }


def _make_spl_transfer_instruction(
    source: str,
    destination: str,
    owner: str,
    amount: int,
) -> MayanSwiftV2LocalSourceSwapInstruction:
    data = bytes((3,)) + _write_uint64_le(amount)
    return {
        "programId": SOLANA_TOKEN_PROGRAM,
        "accounts": [
            {"pubkey": source, "isSigner": False, "isWritable": True},
            {"pubkey": destination, "isSigner": False, "isWritable": True},
            {"pubkey": owner, "isSigner": True, "isWritable": False},
        ],
        "dataBase64": base64.b64encode(data).decode("ascii"),
    }


def _make_compute_unit_price_instruction(
    micro_lamports: int,
) -> MayanSwiftV2LocalSourceSwapInstruction:
    data = bytes((3,)) + _write_uint64_le(micro_lamports)
    return {
        "programId": SOLANA_COMPUTE_BUDGET_PROGRAM,
        "accounts": [],
        "dataBase64": base64.b64encode(data).decode("ascii"),
    }


def _make_swift_init_instruction(
    quote: Mapping[str, object],
    route: _LocalCapability,
    swapper_address: str,
    destination_address: str,
    state_address: str,
    state_token_account: str,
    minimum_intermediate_amount: str,
    cancel_fee: int,
    refund_fee: int,
    submit_fee: int,
    mode: int,
    order_nonce: str,
) -> MayanSwiftV2LocalSourceSwapInstruction:
    relayer_account = _associated_token_address(
        swapper_address, route.source_usdc_address, False
    )
    data = bytearray(198)
    data[0:8] = _hex_to_bytes("0x" + SOLANA_INIT_ORDER_DISCRIMINATOR)
    data[8:16] = _write_uint64_le(_uint64(minimum_intermediate_amount, positive=True))
    data[16] = 0
    data[17:25] = _write_uint64_le(submit_fee)
    data[25:57] = _native_address_bytes(destination_address, route.destination_chain_id)
    data[57:59] = _write_uint16_le(route.destination_wormhole_chain_id)
    data[59:91] = _native_address_bytes(
        route.destination_token_address, route.destination_chain_id
    )
    data[91:99] = _write_uint64_le(_uint64(quote["minimumAmountOut"], positive=True))
    data[99:107] = _write_uint64_le(0)
    data[107:115] = _write_uint64_le(cancel_fee)
    data[115:123] = _write_uint64_le(refund_fee)
    data[123:131] = _write_uint64_le(_uint64(quote["deadline"], positive=True))
    data[131:163] = _zero32()
    data[163] = 0
    data[164] = 0
    data[165] = mode
    data[166:198] = _swift_random(cast(str, quote["quoteId"]), order_nonce)
    accounts: list[MayanSwiftV2LocalSourceSwapInstructionAccount] = [
        {"pubkey": swapper_address, "isSigner": False, "isWritable": False},
        {"pubkey": swapper_address, "isSigner": True, "isWritable": True},
        {"pubkey": state_address, "isSigner": False, "isWritable": True},
        {"pubkey": state_token_account, "isSigner": False, "isWritable": True},
        {"pubkey": relayer_account, "isSigner": False, "isWritable": True},
        {"pubkey": SOLANA_SWIFT_PROGRAM, "isSigner": False, "isWritable": False},
        {"pubkey": route.source_usdc_address, "isSigner": False, "isWritable": False},
        {"pubkey": SOLANA_FEE_MANAGER_PROGRAM, "isSigner": False, "isWritable": False},
        {"pubkey": SOLANA_TOKEN_PROGRAM, "isSigner": False, "isWritable": False},
        {"pubkey": SOLANA_SYSTEM_PROGRAM, "isSigner": False, "isWritable": False},
    ]
    return {
        "programId": SOLANA_SWIFT_PROGRAM,
        "accounts": accounts,
        "dataBase64": base64.b64encode(bytes(data)).decode("ascii"),
    }


@dataclass(slots=True)
class _KeyMeta:
    signer: bool = False
    writable: bool = False
    invoked: bool = False


@dataclass(frozen=True, slots=True)
class _CompiledInstruction:
    program_id_index: int
    account_key_indexes: list[int]
    data: bytes


def _compile_solana_v0(
    payer: str,
    recent_blockhash: str,
    instructions: Sequence[MayanSwiftV2LocalSourceSwapInstruction],
    lookup_tables: Sequence[_LocalLookupTable],
) -> str:
    key_meta: dict[str, _KeyMeta] = {}

    def get_or_insert(address: str) -> _KeyMeta:
        meta = key_meta.get(address)
        if meta is None:
            meta = _KeyMeta()
            key_meta[address] = meta
        return meta

    payer_meta = get_or_insert(payer)
    payer_meta.signer = True
    payer_meta.writable = True
    signer_keys: set[str] = set()
    for instruction in instructions:
        get_or_insert(instruction["programId"]).invoked = True
        for account in instruction["accounts"]:
            if account["isSigner"]:
                signer_keys.add(account["pubkey"])
            meta = get_or_insert(account["pubkey"])
            meta.signer = meta.signer or account["isSigner"]
            meta.writable = meta.writable or account["isWritable"]
    if signer_keys != {payer}:
        _local_invalid()

    lookup_table_lookups: list[tuple[str, list[int], list[int]]] = []
    writable_lookup_keys: list[str] = []
    readonly_lookup_keys: list[str] = []
    for table in lookup_tables:
        writable_indexes: list[int] = []
        readonly_indexes: list[int] = []
        for address, meta in list(key_meta.items()):
            if meta.signer or meta.invoked or not meta.writable:
                continue
            try:
                index = table.addresses.index(address)
            except ValueError:
                continue
            if index > 255:
                _local_invalid()
            writable_indexes.append(index)
            writable_lookup_keys.append(address)
            del key_meta[address]
        for address, meta in list(key_meta.items()):
            if meta.signer or meta.invoked or meta.writable:
                continue
            try:
                index = table.addresses.index(address)
            except ValueError:
                continue
            if index > 255:
                _local_invalid()
            readonly_indexes.append(index)
            readonly_lookup_keys.append(address)
            del key_meta[address]
        if writable_indexes or readonly_indexes:
            lookup_table_lookups.append((table.address, writable_indexes, readonly_indexes))
    if len(key_meta) > 256 or len(lookup_table_lookups) > MAX_LOOKUP_TABLES:
        _local_invalid()
    entries = list(key_meta.items())
    writable_signers = [entry for entry in entries if entry[1].signer and entry[1].writable]
    readonly_signers = [entry for entry in entries if entry[1].signer and not entry[1].writable]
    writable_non_signers = [
        entry for entry in entries if not entry[1].signer and entry[1].writable
    ]
    readonly_non_signers = [
        entry for entry in entries if not entry[1].signer and not entry[1].writable
    ]
    if (
        not writable_signers
        or writable_signers[0][0] != payer
        or len(writable_signers) != 1
        or readonly_signers
    ):
        _local_invalid()
    static_keys = [
        address for address, _ in writable_signers
    ] + [
        address for address, _ in readonly_signers
    ] + [
        address for address, _ in writable_non_signers
    ] + [
        address for address, _ in readonly_non_signers
    ]
    all_keys = [*static_keys, *writable_lookup_keys, *readonly_lookup_keys]
    if len(all_keys) > 256:
        _local_invalid()
    key_indexes = {address: index for index, address in enumerate(all_keys)}
    compiled: list[_CompiledInstruction] = []
    for instruction in instructions:
        program_index = key_indexes.get(instruction["programId"])
        if program_index is None:
            _local_invalid()
        account_indexes: list[int] = []
        for account in instruction["accounts"]:
            account_index = key_indexes.get(account["pubkey"])
            if account_index is None:
                _local_invalid()
            account_indexes.append(account_index)
        compiled.append(
            _CompiledInstruction(
                program_id_index=program_index,
                account_key_indexes=account_indexes,
                data=_encode_instruction_data(instruction["dataBase64"]),
            )
        )
    compiled_bytes = _concat(
        _encode_shortvec(len(compiled)),
        *(
            _concat(
                bytes((instruction.program_id_index,)),
                _encode_shortvec(len(instruction.account_key_indexes)),
                bytes(instruction.account_key_indexes),
                _encode_shortvec(len(instruction.data)),
                instruction.data,
            )
            for instruction in compiled
        ),
    )
    lookup_bytes = _concat(
        _encode_shortvec(len(lookup_table_lookups)),
        *(
            _concat(
                _base58_decode_local(address),
                _encode_shortvec(len(writable_indexes)),
                bytes(writable_indexes),
                _encode_shortvec(len(readonly_indexes)),
                bytes(readonly_indexes),
            )
            for address, writable_indexes, readonly_indexes in lookup_table_lookups
        ),
    )
    header = bytes(
        (
            len(writable_signers) + len(readonly_signers),
            len(readonly_signers),
            len(readonly_non_signers),
        )
    )
    message = _concat(
        b"\x80",
        header,
        _encode_shortvec(len(static_keys)),
        *(_base58_decode_local(address) for address in static_keys),
        _base58_decode_local(_canonical_solana_address(recent_blockhash)),
        compiled_bytes,
        lookup_bytes,
    )
    required_signatures = len(writable_signers) + len(readonly_signers)
    transaction = _concat(
        _encode_shortvec(required_signatures),
        b"\0" * (required_signatures * 64),
        message,
    )
    if len(transaction) > MAX_SOLANA_TRANSACTION_BYTES:
        _local_invalid()
    return base64.b64encode(transaction).decode("ascii")
