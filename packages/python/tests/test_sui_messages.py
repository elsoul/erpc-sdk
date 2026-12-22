from __future__ import annotations

import base64
import json
import math
import tracemalloc
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest

from erpc_sdk import (
    SUI_GRPC_WEB_CONTENT_TYPE,
    SUI_GRPC_WEB_METHODS,
    ErpcClient,
    ErpcClientConfig,
    ErpcConfigError,
    ErpcHttpError,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    SuiGrpcWebEndpointConfig,
)
from erpc_sdk._sui_codec import decode_message, encode_message
from erpc_sdk.sui import PendingSuiGrpcWebRequest
from erpc_sdk.sui_rpc_v2 import _MESSAGES, ExecuteTransactionRequest

_REGISTRY = Path(__file__).resolve().parents[3] / "registry"
_VECTORS = json.loads((_REGISTRY / "fixtures" / "sui-rpc-v2-vectors.json").read_text())
_CASES = _VECTORS["cases"]
_METHODS = _VECTORS["methods"]
_SURFACES = json.loads((_REGISTRY / "fixtures" / "documented-rpc-vectors.json").read_text())[
    "surfaces"
]
_NAMES = {
    method["operation"]: method["publicNames"]["python"]
    for surface in _SURFACES
    if surface["clientContractId"] == "client-sui-grpc"
    for method in surface["methods"]
}


def _native(name: str, value: dict[str, Any]) -> dict[str, Any]:
    """The vector's JSON form of a message as this package returns it."""

    def field(key: str, item: Any) -> Any:
        _, kind, ref, form = _MESSAGES[name][key]

        def one(entry: Any) -> Any:
            if kind == "message":
                return _native(ref, entry)
            if kind == "bytes":
                return base64.b64decode(entry)
            return int(entry) if kind in {"int64", "uint64"} else entry

        if form == "map":
            return {entry: one(content) for entry, content in item.items()}
        return [one(entry) for entry in item] if form == "repeated" else one(item)

    return {key: field(key, item) for key, item in value.items()}


def _frame(flag: int, payload: bytes) -> bytes:
    return bytes([flag]) + len(payload).to_bytes(4, "big") + payload


_OK = _frame(0x80, b"grpc-status: 0\r\n")


@asynccontextmanager
async def _client(
    body: bytes = b"",
    *,
    status: int = 200,
    headers: dict[str, str] | None = None,
    config: ErpcClientConfig | None = None,
) -> AsyncIterator[tuple[ErpcClient, list[httpx.Request]]]:
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(
            status,
            content=body,
            headers={"content-type": SUI_GRPC_WEB_CONTENT_TYPE, **(headers or {})},
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        client = ErpcClient(
            config or ErpcClientConfig("sui-key", headers={"x-tenant": " tenant-secret "}),
            http_client=http,
        )
        try:
            yield client, sent
        finally:
            await client.close()


@pytest.mark.parametrize(
    "case", _CASES, ids=[f"{case['message']}-{index}" for index, case in enumerate(_CASES)]
)
def test_every_vector_decodes_to_its_value_and_back(case: dict[str, Any]) -> None:
    value = _native(case["message"], case["value"])
    payload = bytes.fromhex(case["hex"])
    assert decode_message(case["message"], payload) == value
    assert encode_message(case["message"], value) == payload


@pytest.mark.parametrize(
    ("message", "payload", "value"),
    [
        pytest.param("FieldMask", "0a01612801", {"paths": ["a"]}, id="unknown field"),
        pytest.param("CleverError", "2a01613201ff", {"raw": b"\xff"}, id="last of a oneof"),
        pytest.param("AllowedProposers", "10011002", {"proposers": [1, 2]}, id="unpacked"),
        pytest.param("AllowedProposers", "12020102", {"proposers": [1, 2]}, id="packed"),
        pytest.param(
            "GetTransactionRequest",
            "12030a016112030a0162",
            {"read_mask": {"paths": ["a", "b"]}},
            id="message in two parts",
        ),
        pytest.param("UserSignature", "10e707", {"scheme": 999}, id="unknown enum number"),
        pytest.param("Timestamp", "", {"seconds": 0, "nanos": 0}, id="fields without presence"),
        pytest.param("Struct", "0a030a0161", {"fields": {"a": {}}}, id="map entry without value"),
    ],
)
def test_decoding_follows_the_wire_rules(message: str, payload: str, value: object) -> None:
    assert decode_message(message, bytes.fromhex(payload)) == value


def _nested_lists(depth: int) -> dict[str, Any]:
    value: dict[str, Any] = {}
    for _ in range(depth):
        value = {"list_value": {"values": [value]}}
    return value


@pytest.mark.parametrize(
    ("message", "payload"),
    [
        pytest.param("FieldMask", "0aff", id="truncated length"),
        pytest.param("FieldMask", "0801", id="wrong wire type"),
        pytest.param("Struct", "0a021001", id="wrong wire type in a map entry"),
        pytest.param("FieldMask", "0a01ff", id="not UTF-8"),
        pytest.param("ListValue", "0a00" * (2**20 + 1), id="more than 1,048,576 messages"),
        pytest.param("Publish", "0a00" * (2**20 + 1), id="more than 1,048,576 bytes values"),
        pytest.param("Value", "1100", id="truncated double"),
    ],
)
def test_malformed_bytes_are_an_invalid_response(message: str, payload: str) -> None:
    with pytest.raises(ErpcInvalidResponseError) as captured:
        decode_message(message, bytes.fromhex(payload))
    assert captured.value.__context__ is None


def test_messages_nest_at_most_100_deep_in_both_directions() -> None:
    deepest = encode_message("Value", _nested_lists(50))
    assert decode_message("Value", deepest) == _nested_lists(50)
    with pytest.raises(ErpcConfigError, match="nested at most 100 deep"):
        encode_message("ListValue", {"values": [_nested_lists(50)]})
    with pytest.raises(ErpcInvalidResponseError):
        decode_message(
            "ListValue", b"\x0a" + bytes([len(deepest) & 0x7F | 0x80, len(deepest) >> 7]) + deepest
        )


def test_nested_messages_are_read_without_copying_the_response() -> None:
    payload = encode_message("Value", {"string_value": "x" * 2**20})
    for _ in range(49):
        for field in (1, 6):
            size = len(payload)
            length = bytes([size & 127 | 128, size >> 7 & 127 | 128, size >> 14])
            payload = bytes([field << 3 | 2]) + length + payload
    tracemalloc.start()
    try:
        decode_message("Value", payload)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 4 * len(payload)


@pytest.mark.parametrize("method", _METHODS, ids=[item["publicOperation"] for item in _METHODS])
async def test_every_method_posts_its_message_once_and_returns_the_whole_response(
    method: dict[str, str],
) -> None:
    request, response = (
        next(
            case
            for case in _CASES
            if case["wireOperation"] == method["wireOperation"] and case["side"] == side
        )
        for side in ("request", "response")
    )
    async with _client(_frame(0, bytes.fromhex(response["hex"])) + _OK) as (client, sent):
        call = getattr(client.sui.grpc, _NAMES[method["publicOperation"]])
        assert call.__annotations__ == {
            "request": f"sui_rpc_v2.{method['request']}",
            "return": f"PendingSuiGrpcWebRequest[sui_rpc_v2.{method['response']}]",
        }
        result = await call(_native(request["message"], request["value"])).send()
    assert result == _native(response["message"], response["value"])
    assert [str(item.url) for item in sent] == [f"https://sui.erpc.global{method['wireOperation']}"]
    assert sent[0].content == _frame(0, bytes.fromhex(request["hex"]))


def test_the_19_documented_paths_are_listed_released_ones_first() -> None:
    released = (
        "/sui.rpc.v2.LedgerService/GetServiceInfo",
        "/sui.rpc.v2.LedgerService/GetObject",
        "/sui.rpc.v2.StateService/GetBalance",
    )
    added = tuple(item["wireOperation"] for item in _METHODS)
    assert SUI_GRPC_WEB_METHODS == released + tuple(path for path in added if path not in released)
    assert len(SUI_GRPC_WEB_METHODS) == 19


@pytest.mark.parametrize(
    ("name", "message", "path"),
    [
        ("get_transaction", {"digests": "a"}, "GetTransactionRequest"),
        ("get_transaction", None, "GetTransactionRequest"),
        ("get_transaction", {"digest": 1}, "GetTransactionRequest.digest"),
        ("get_transaction", {"digest": None}, "GetTransactionRequest.digest"),
        ("get_transaction", {"digest": "\ud800"}, "GetTransactionRequest.digest"),
        ("get_transaction", {"read_mask": []}, "GetTransactionRequest.read_mask"),
        (
            "get_transaction",
            {"read_mask": {"paths": "digest"}},
            "GetTransactionRequest.read_mask.paths",
        ),
        ("get_checkpoint", {"sequence_number": 1, "digest": "a"}, "GetCheckpointRequest"),
        ("get_checkpoint", {"sequence_number": 1 << 64}, "GetCheckpointRequest.sequence_number"),
        ("get_checkpoint", {"sequence_number": -1}, "GetCheckpointRequest.sequence_number"),
        ("get_checkpoint", {"sequence_number": True}, "GetCheckpointRequest.sequence_number"),
        ("get_checkpoint", {"sequence_number": 1.0}, "GetCheckpointRequest.sequence_number"),
        (
            "execute_transaction",
            {"signatures": [{"scheme": "NO_SUCH_SCHEME"}]},
            "ExecuteTransactionRequest.signatures[0].scheme",
        ),
        (
            "execute_transaction",
            {"transaction": {"bcs": {"value": "AA=="}}},
            "ExecuteTransactionRequest.transaction.bcs.value",
        ),
    ],
)
async def test_a_request_that_does_not_fit_its_message_is_refused_before_io(
    name: str, message: object, path: str
) -> None:
    async with _client() as (client, sent):
        with pytest.raises(ErpcConfigError) as captured:
            getattr(client.sui.grpc, name)(message)
    assert str(captured.value).startswith(f"Sui {path} must be ")
    assert captured.value.__context__ is None
    assert sent == []


@pytest.mark.parametrize(
    ("message", "value", "path"),
    [
        ("Struct", {"fields": {"\ud800": {}}}, "Struct.fields key"),
        ("Struct", {"fields": {1: {}}}, "Struct.fields key"),
        ("Struct", {"fields": {"a": {"bool_value": 1}}}, "Struct.fields.a.bool_value"),
        ("Value", {"number_value": 10**400}, "Value.number_value"),
        ("Value", {"number_value": "1"}, "Value.number_value"),
    ],
)
def test_map_keys_and_numbers_are_checked(message: str, value: object, path: str) -> None:
    with pytest.raises(ErpcConfigError) as captured:
        encode_message(message, value)
    assert str(captured.value).startswith(f"Sui {path} must be ")
    assert captured.value.__context__ is None


def test_a_number_may_be_an_integer_or_not_finite() -> None:
    whole = decode_message("Value", encode_message("Value", {"number_value": 2}))
    assert whole == {"number_value": 2.0}
    infinite = encode_message("Value", {"number_value": math.inf})
    assert decode_message("Value", infinite) == {"number_value": math.inf}


async def test_the_request_limit_includes_the_frame() -> None:
    def request(size: int) -> ExecuteTransactionRequest:
        return {"transaction": {"bcs": {"value": bytes(size)}}}

    async with _client(_frame(0, b"") + _OK) as (client, sent):
        overhead = len(encode_message("ExecuteTransactionRequest", request(500_000))) - 500_000
        largest = (1 << 20) - 5 - overhead
        await client.sui.grpc.execute_transaction(request(largest)).send()
        with pytest.raises(ErpcConfigError, match="exceeds 1 MiB"):
            client.sui.grpc.execute_transaction(request(largest + 1))
    assert [len(item.content) for item in sent] == [1 << 20]


_MESSAGE = "no%20object for sui-key, tenant-secret%20or%20%E2%9C%93"
_STATUS = _frame(0x80, f"grpc-status: 5\r\ngrpc-message: {_MESSAGE}\r\n".encode())


@pytest.mark.parametrize(
    ("body", "headers"),
    [
        pytest.param(_frame(0, b"") + _STATUS, {}, id="trailer after a message"),
        pytest.param(_STATUS, {}, id="trailer alone"),
        pytest.param(b"", {"grpc-status": "5", "grpc-message": _MESSAGE}, id="HTTP headers"),
    ],
)
async def test_a_grpc_status_raises_the_server_error_once_without_a_credential(
    body: bytes, headers: dict[str, str]
) -> None:
    async with _client(body, headers=headers) as (client, sent):
        grpc = client.sui.grpc
        calls: list[PendingSuiGrpcWebRequest[Any]] = [
            grpc.get_transaction({"digest": "a"}),
            grpc.get_service_info(),
            grpc.get_object("0x5"),
            grpc.get_balance("0x5", "0x2::sui::SUI"),
        ]
        for call in calls:
            with pytest.raises(ErpcJsonRpcError) as captured:
                await call.send()
            assert captured.value.rpc_code == 5
            assert str(captured.value) == "no object for [REDACTED], [REDACTED] or ✓"
    assert len(sent) == 4


async def test_a_server_error_over_8_kib_in_the_http_headers_is_refused() -> None:
    headers = {"grpc-status": "5", "grpc-message": "a" * 8193}
    async with _client(b"", headers=headers) as (client, _):
        with pytest.raises(ErpcInvalidResponseError):
            await client.sui.grpc.get_epoch({}).send()


async def test_the_credentials_of_a_direct_endpoint_are_redacted() -> None:
    config = ErpcClientConfig(
        sui_grpc_web=SuiGrpcWebEndpointConfig(
            "https://sui.example/path-secret?token=query-secret",
            headers={"authorization": "Bearer header-secret"},
        )
    )
    text = b"grpc-status: 7\r\ngrpc-message: path-secret query-secret header-secret 100%\r\n"
    async with _client(_frame(0x80, text), config=config) as (client, _):
        with pytest.raises(ErpcJsonRpcError) as captured:
            await client.sui.grpc.get_epoch({}).send()
    assert str(captured.value) == "[REDACTED] [REDACTED] [REDACTED] 100%"


@pytest.mark.parametrize("status", ["05", "-1", "x", "\u0665"])
async def test_a_status_that_is_not_a_number_is_an_invalid_response(status: str) -> None:
    async with _client(_frame(0x80, f"grpc-status: {status}\r\n".encode())) as (client, _):
        with pytest.raises(ErpcInvalidResponseError):
            await client.sui.grpc.get_epoch({}).send()


async def test_a_transaction_is_sent_once_when_the_endpoint_answers_502() -> None:
    request: ExecuteTransactionRequest = {"transaction": {"bcs": {"value": b"\x01"}}}
    async with _client(status=502) as (client, sent):
        with pytest.raises(ErpcHttpError) as captured:
            await client.sui.grpc.execute_transaction(request).send()
    assert captured.value.status == 502
    assert len(sent) == 1
