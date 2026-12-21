"""Public Sui gRPC-Web client."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from typing import TYPE_CHECKING, Any, Generic, TypeVar

from ._sui_grpc_web import (
    SUI_GRPC_WEB_CONTENT_TYPE,
    SUI_GRPC_WEB_METHODS,
    SuiGrpcWebTransport,
)
from ._sui_proto import (
    SuiBalanceWire,
    SuiObjectSummaryWire,
    SuiServiceInfoWire,
    _frame_request,
    decode_balance_response,
    decode_object_response,
    decode_service_info_response,
    encode_get_balance_request,
    encode_get_object_request,
    encode_get_service_info_request,
)
from .errors import ErpcConfigError
from .types import DEFAULT_REQUEST_OPTIONS, RequestOptions

if TYPE_CHECKING:
    from . import sui_rpc_v2

T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class SuiServiceInfo:
    chain_id: str
    chain: str
    epoch: int
    checkpoint_height: int
    timestamp_seconds: int
    timestamp_nanos: int
    lowest_available_checkpoint: int
    lowest_available_checkpoint_objects: int
    server: str | None = None


@dataclass(frozen=True, slots=True)
class SuiObjectSummary:
    object_id: str
    version: int
    digest: str


@dataclass(frozen=True, slots=True)
class SuiBalance:
    coin_type: str
    balance: int
    address_balance: int
    coin_balance: int


class PendingSuiGrpcWebRequest(Generic[T]):
    """Inert Sui call that starts transport work only when ``send`` is awaited."""

    __slots__ = ("_transport", "_method", "_body", "_decode", "_raises_status")

    def __init__(
        self,
        transport: SuiGrpcWebTransport,
        method: str,
        body: bytes,
        decode: Callable[[bytes], T],
        raises_status: bool = False,
    ) -> None:
        self._transport = transport
        self._method = method
        self._body = body
        self._decode = decode
        self._raises_status = raises_status

    async def send(self, options: RequestOptions = DEFAULT_REQUEST_OPTIONS) -> T:
        return self._decode(
            await self._transport.execute(
                self._method, self._body, options, raises_status=self._raises_status
            )
        )


class SuiGrpcWebClient:
    __slots__ = ("_transport",)

    def __init__(self, transport: SuiGrpcWebTransport) -> None:
        self._transport = transport

    @property
    def endpoint(self) -> str:
        return self._transport.endpoint

    def get_service_info(self) -> PendingSuiGrpcWebRequest[SuiServiceInfo]:
        return PendingSuiGrpcWebRequest(
            self._transport,
            SUI_GRPC_WEB_METHODS[0],
            encode_get_service_info_request(),
            _decode_service_info,
        )

    def get_object(
        self,
        object_id: str,
        version: int | None = None,
    ) -> PendingSuiGrpcWebRequest[SuiObjectSummary]:
        if not isinstance(object_id, str):
            raise ErpcConfigError("Sui object ID is invalid")
        return PendingSuiGrpcWebRequest(
            self._transport,
            SUI_GRPC_WEB_METHODS[1],
            encode_get_object_request(object_id, version),
            _decode_object_summary,
        )

    def get_balance(
        self,
        owner: str,
        coin_type: str,
    ) -> PendingSuiGrpcWebRequest[SuiBalance]:
        return PendingSuiGrpcWebRequest(
            self._transport,
            SUI_GRPC_WEB_METHODS[2],
            encode_get_balance_request(owner, coin_type),
            _decode_balance,
        )

    def _call(self, method: str, request: object) -> PendingSuiGrpcWebRequest[Any]:
        # Loaded with the first message: building its types would slow every import of the SDK.
        from ._sui_codec import decode_message, encode_message

        name = method.rpartition("/")[2]
        return PendingSuiGrpcWebRequest(
            self._transport,
            f"/sui.rpc.v2.{method}",
            _frame_request(encode_message(f"{name}Request", request)),
            partial(decode_message, f"{name}Response"),
            raises_status=True,
        )

    def get_checkpoint(
        self, request: sui_rpc_v2.GetCheckpointRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.GetCheckpointResponse]:
        return self._call("LedgerService/GetCheckpoint", request)

    def get_epoch(
        self, request: sui_rpc_v2.GetEpochRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.GetEpochResponse]:
        return self._call("LedgerService/GetEpoch", request)

    def get_object_with_read_mask(
        self, request: sui_rpc_v2.GetObjectRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.GetObjectResponse]:
        return self._call("LedgerService/GetObject", request)

    def get_transaction(
        self, request: sui_rpc_v2.GetTransactionRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.GetTransactionResponse]:
        return self._call("LedgerService/GetTransaction", request)

    def get_datatype(
        self, request: sui_rpc_v2.GetDatatypeRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.GetDatatypeResponse]:
        return self._call("MovePackageService/GetDatatype", request)

    def get_function(
        self, request: sui_rpc_v2.GetFunctionRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.GetFunctionResponse]:
        return self._call("MovePackageService/GetFunction", request)

    def get_package(
        self, request: sui_rpc_v2.GetPackageRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.GetPackageResponse]:
        return self._call("MovePackageService/GetPackage", request)

    def list_package_versions(
        self, request: sui_rpc_v2.ListPackageVersionsRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.ListPackageVersionsResponse]:
        return self._call("MovePackageService/ListPackageVersions", request)

    def lookup_name(
        self, request: sui_rpc_v2.LookupNameRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.LookupNameResponse]:
        return self._call("NameService/LookupName", request)

    def reverse_lookup_name(
        self, request: sui_rpc_v2.ReverseLookupNameRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.ReverseLookupNameResponse]:
        return self._call("NameService/ReverseLookupName", request)

    def verify_signature(
        self, request: sui_rpc_v2.VerifySignatureRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.VerifySignatureResponse]:
        return self._call("SignatureVerificationService/VerifySignature", request)

    def get_coin_info(
        self, request: sui_rpc_v2.GetCoinInfoRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.GetCoinInfoResponse]:
        return self._call("StateService/GetCoinInfo", request)

    def list_balances(
        self, request: sui_rpc_v2.ListBalancesRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.ListBalancesResponse]:
        return self._call("StateService/ListBalances", request)

    def list_dynamic_fields(
        self, request: sui_rpc_v2.ListDynamicFieldsRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.ListDynamicFieldsResponse]:
        return self._call("StateService/ListDynamicFields", request)

    def list_owned_objects(
        self, request: sui_rpc_v2.ListOwnedObjectsRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.ListOwnedObjectsResponse]:
        return self._call("StateService/ListOwnedObjects", request)

    def execute_transaction(
        self, request: sui_rpc_v2.ExecuteTransactionRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.ExecuteTransactionResponse]:
        return self._call("TransactionExecutionService/ExecuteTransaction", request)

    def simulate_transaction(
        self, request: sui_rpc_v2.SimulateTransactionRequest
    ) -> PendingSuiGrpcWebRequest[sui_rpc_v2.SimulateTransactionResponse]:
        return self._call("TransactionExecutionService/SimulateTransaction", request)


@dataclass(frozen=True, slots=True)
class SuiClient:
    grpc: SuiGrpcWebClient


def _service_info(value: SuiServiceInfoWire) -> SuiServiceInfo:
    return SuiServiceInfo(
        chain_id=value.chain_id,
        chain=value.chain,
        epoch=value.epoch,
        checkpoint_height=value.checkpoint_height,
        timestamp_seconds=value.timestamp.seconds,
        timestamp_nanos=value.timestamp.nanos,
        lowest_available_checkpoint=value.lowest_available_checkpoint,
        lowest_available_checkpoint_objects=value.lowest_available_checkpoint_objects,
        server=value.server,
    )


def _decode_service_info(payload: bytes) -> SuiServiceInfo:
    return _service_info(decode_service_info_response(payload))


def _object_summary(value: SuiObjectSummaryWire) -> SuiObjectSummary:
    return SuiObjectSummary(value.object_id, value.version, value.digest)


def _decode_object_summary(payload: bytes) -> SuiObjectSummary:
    return _object_summary(decode_object_response(payload))


def _balance(value: SuiBalanceWire) -> SuiBalance:
    return SuiBalance(value.coin_type, value.balance, value.address_balance, value.coin_balance)


def _decode_balance(payload: bytes) -> SuiBalance:
    return _balance(decode_balance_response(payload))


def create_sui_client(transport: SuiGrpcWebTransport) -> SuiClient:
    return SuiClient(grpc=SuiGrpcWebClient(transport))


__all__ = [
    "PendingSuiGrpcWebRequest",
    "SUI_GRPC_WEB_CONTENT_TYPE",
    "SUI_GRPC_WEB_METHODS",
    "SuiBalance",
    "SuiClient",
    "SuiGrpcWebClient",
    "SuiObjectSummary",
    "SuiServiceInfo",
    "create_sui_client",
]
