"""NEAR JSON-RPC client."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, cast

from ._documented_rpc_methods import NearExtendedMethods
from ._service_rpc import documented_wire_operations, require_method
from .errors import ErpcConfigError, ErpcInvalidResponseError
from .near_references import (
    U64_MAX,
    NearAccessKeyReference,
    NearBlockId,
    NearBlockReference,
    NearChunkReference,
    NearEpochReference,
    NearFinality,
    NearTransactionReference,
    NearWaitUntil,
    reference_params,
)
from .near_transport import (
    NearJsonValue,
    NearPendingRequest,
    _NearIntegerToken,
    _ordinary_integer_token,
    as_near_json,
)
from .types import JsonRpcParams, RequestOptions, RpcBatchCall

NEAR_RPC_METHODS = documented_wire_operations("client-near-rpc")


def _invalid() -> ErpcInvalidResponseError:
    return ErpcInvalidResponseError("ERPC returned an invalid NEAR response")


def _freeze_json(value: object) -> object:
    if isinstance(value, _NearIntegerToken):
        return _ordinary_integer_token(value)
    if isinstance(value, dict):
        return MappingProxyType(
            {str(key): cast(NearJsonValue, _freeze_json(item)) for key, item in value.items()}
        )
    if isinstance(value, list):
        return tuple(_freeze_json(item) for item in value)
    return value


def _object(value: object) -> dict[str, NearJsonValue]:
    if not isinstance(value, dict):
        raise _invalid()
    return value


def _required(value: dict[str, NearJsonValue], key: str) -> NearJsonValue:
    if key not in value:
        raise _invalid()
    return value[key]


def _string(value: object) -> str:
    if not isinstance(value, str):
        raise _invalid()
    return value


def _boolean(value: object) -> bool:
    if not isinstance(value, bool):
        raise _invalid()
    return value


def _u64(value: object) -> int:
    if isinstance(value, _NearIntegerToken):
        raw = value.raw
        if raw == "0":
            return 0
        if (
            not raw
            or raw[0] == "-"
            or raw[0] == "0"
            or not all("0" <= character <= "9" for character in raw)
            or len(raw) > len(str(U64_MAX))
            or (len(raw) == len(str(U64_MAX)) and raw > str(U64_MAX))
        ):
            raise _invalid()
        return int(raw)
    if not isinstance(value, int) or isinstance(value, bool) or value < 0 or value > U64_MAX:
        raise _invalid()
    return value


def _optional_u64(value: dict[str, NearJsonValue], key: str) -> int | None:
    if key not in value or value[key] is None:
        return None
    return _u64(value[key])


def _optional_string(value: dict[str, NearJsonValue], key: str) -> str | None:
    if key not in value or value[key] is None:
        return None
    return _string(value[key])


def _additional(value: dict[str, NearJsonValue], known: set[str]) -> dict[str, NearJsonValue]:
    return cast(
        dict[str, NearJsonValue],
        MappingProxyType(
            {
                key: cast(NearJsonValue, _freeze_json(item))
                for key, item in value.items()
                if key not in known
            }
        ),
    )


@dataclass(frozen=True, slots=True)
class NearSyncInfo:
    latest_block_hash: str
    latest_block_height: int
    latest_block_time: str
    latest_state_root: str
    syncing: bool
    additional: dict[str, NearJsonValue]

    @classmethod
    def from_value(cls, value: object) -> NearSyncInfo:
        item = _object(value)
        return cls(
            _string(_required(item, "latest_block_hash")),
            _u64(_required(item, "latest_block_height")),
            _string(_required(item, "latest_block_time")),
            _string(_required(item, "latest_state_root")),
            _boolean(_required(item, "syncing")),
            _additional(
                item,
                {
                    "latest_block_hash",
                    "latest_block_height",
                    "latest_block_time",
                    "latest_state_root",
                    "syncing",
                },
            ),
        )


@dataclass(frozen=True, slots=True)
class NearNodeVersion:
    version: str
    build: str
    rustc_version: str | None
    additional: dict[str, NearJsonValue]

    @classmethod
    def from_value(cls, value: object) -> NearNodeVersion:
        item = _object(value)
        return cls(
            _string(_required(item, "version")),
            _string(_required(item, "build")),
            _optional_string(item, "rustc_version"),
            _additional(item, {"version", "build", "rustc_version"}),
        )


@dataclass(frozen=True, slots=True)
class NearStatus:
    chain_id: str
    genesis_hash: str
    latest_protocol_version: int
    protocol_version: int
    sync_info: NearSyncInfo
    version: NearNodeVersion
    additional: dict[str, NearJsonValue]

    @classmethod
    def from_value(cls, value: object) -> NearStatus:
        item = _object(value)
        return cls(
            _string(_required(item, "chain_id")),
            _string(_required(item, "genesis_hash")),
            _u64(_required(item, "latest_protocol_version")),
            _u64(_required(item, "protocol_version")),
            NearSyncInfo.from_value(_required(item, "sync_info")),
            NearNodeVersion.from_value(_required(item, "version")),
            _additional(
                item,
                {
                    "chain_id",
                    "genesis_hash",
                    "latest_protocol_version",
                    "protocol_version",
                    "sync_info",
                    "version",
                },
            ),
        )


@dataclass(frozen=True, slots=True)
class NearBlockHeader:
    hash: str
    height: int
    prev_hash: str
    timestamp: int
    timestamp_nanosec: str
    gas_price: str
    total_supply: str
    additional: dict[str, NearJsonValue]

    @classmethod
    def from_value(cls, value: object) -> NearBlockHeader:
        item = _object(value)
        return cls(
            _string(_required(item, "hash")),
            _u64(_required(item, "height")),
            _string(_required(item, "prev_hash")),
            _u64(_required(item, "timestamp")),
            _string(_required(item, "timestamp_nanosec")),
            _string(_required(item, "gas_price")),
            _string(_required(item, "total_supply")),
            _additional(
                item,
                {
                    "hash",
                    "height",
                    "prev_hash",
                    "timestamp",
                    "timestamp_nanosec",
                    "gas_price",
                    "total_supply",
                },
            ),
        )


@dataclass(frozen=True, slots=True)
class NearBlockView:
    author: str
    header: NearBlockHeader
    chunks: tuple[NearJsonValue, ...]
    additional: dict[str, NearJsonValue]

    @classmethod
    def from_value(cls, value: object) -> NearBlockView:
        item = _object(value)
        chunks_value = _required(item, "chunks")
        if not isinstance(chunks_value, list):
            raise _invalid()
        chunks = tuple(cast(NearJsonValue, _freeze_json(chunk)) for chunk in chunks_value)
        return cls(
            _string(_required(item, "author")),
            NearBlockHeader.from_value(_required(item, "header")),
            chunks,
            _additional(item, {"author", "header", "chunks"}),
        )


@dataclass(frozen=True, slots=True)
class NearAccountView:
    amount: str
    locked: str
    code_hash: str
    storage_usage: int
    storage_paid_at: int | None
    block_height: int
    block_hash: str
    state: str | None
    bootstrap_nonce: int | None
    global_contract_account_id: str | None
    global_contract_hash: str | None
    additional: dict[str, NearJsonValue]

    @classmethod
    def from_value(cls, value: object) -> NearAccountView:
        item = _object(value)
        return cls(
            _string(_required(item, "amount")),
            _string(_required(item, "locked")),
            _string(_required(item, "code_hash")),
            _u64(_required(item, "storage_usage")),
            _optional_u64(item, "storage_paid_at"),
            _u64(_required(item, "block_height")),
            _string(_required(item, "block_hash")),
            _optional_string(item, "state"),
            _optional_u64(item, "bootstrap_nonce"),
            _optional_string(item, "global_contract_account_id"),
            _optional_string(item, "global_contract_hash"),
            _additional(
                item,
                {
                    "amount",
                    "locked",
                    "code_hash",
                    "storage_usage",
                    "storage_paid_at",
                    "block_height",
                    "block_hash",
                    "state",
                    "bootstrap_nonce",
                    "global_contract_account_id",
                    "global_contract_hash",
                },
            ),
        )


class NearRpcClient(NearExtendedMethods):
    """Every documented NEAR method, plus ``request``, ``raw``, and ``batch``."""

    __slots__ = ()

    def request(
        self, method: str, params: JsonRpcParams | None = None
    ) -> NearPendingRequest[NearJsonValue]:
        """Call a documented method by its wire name."""
        require_method(method, NEAR_RPC_METHODS)
        return self.raw(method, params)

    def raw(
        self, method: str, params: JsonRpcParams | None = None
    ) -> NearPendingRequest[NearJsonValue]:
        """Call any method and return the JSON result unchecked."""
        require_method(method)

        async def execute(options: RequestOptions) -> NearJsonValue:
            wire = [] if params is None else params
            return as_near_json(await self._transport.request(method, wire, options))

        return NearPendingRequest(execute)

    def batch(self, calls: Sequence[RpcBatchCall]) -> NearPendingRequest[list[NearJsonValue]]:
        """Send up to 100 calls in one HTTP request; results keep the call order."""
        batch = tuple(calls)

        async def execute(options: RequestOptions) -> list[NearJsonValue]:
            return [as_near_json(item) for item in await self._transport.batch(batch, options)]

        return NearPendingRequest(execute)

    def status(self) -> NearPendingRequest[Any]:
        async def execute(options: RequestOptions) -> NearStatus:
            return NearStatus.from_value(await self._transport.request("status", [], options))

        return NearPendingRequest(execute)

    def block(self, reference: NearBlockReference) -> NearPendingRequest[Any]:
        params = reference_params(NearBlockReference, reference)

        async def execute(options: RequestOptions) -> NearBlockView:
            return NearBlockView.from_value(await self._transport.request("block", params, options))

        return NearPendingRequest(execute)

    def view_account(
        self, account_id: str, reference: NearBlockReference
    ) -> NearPendingRequest[Any]:
        if not isinstance(account_id, str) or not account_id:
            raise ErpcConfigError("NEAR account ID is invalid")
        params: dict[str, str | int] = {
            "request_type": "view_account",
            "account_id": account_id,
        }
        params.update(reference_params(NearBlockReference, reference))

        async def execute(options: RequestOptions) -> NearAccountView:
            return NearAccountView.from_value(
                await self._transport.request("query", params, options)
            )

        return NearPendingRequest(execute)


@dataclass(frozen=True, slots=True)
class NearClient:
    rpc: NearRpcClient


def create_near_client(transport: Any) -> NearClient:
    return NearClient(rpc=NearRpcClient(transport))


__all__ = [
    "NEAR_RPC_METHODS",
    "NearAccessKeyReference",
    "NearAccountView",
    "NearBlockHeader",
    "NearBlockId",
    "NearBlockReference",
    "NearBlockView",
    "NearChunkReference",
    "NearClient",
    "NearEpochReference",
    "NearFinality",
    "NearJsonValue",
    "NearNodeVersion",
    "NearPendingRequest",
    "NearRpcClient",
    "NearStatus",
    "NearSyncInfo",
    "NearTransactionReference",
    "NearWaitUntil",
    "create_near_client",
]
