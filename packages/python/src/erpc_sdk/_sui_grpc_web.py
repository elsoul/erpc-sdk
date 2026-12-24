"""Private streamed gRPC-Web transport for the Sui client."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Mapping
from typing import Any, cast
from urllib.parse import unquote

import httpx

from ._failure import http_error, transport_error
from ._http_post import _append_path, _send_and_read, _ServiceTransport
from ._http_request import _run_with_deadline
from ._rpc_network_contract_data import RPC_NETWORK_CONTRACT as _RPC_NETWORK_CONTRACT
from ._sui_wire import SUI_RESPONSE_LIMIT, SUI_TRAILER_LIMIT
from .config import (
    RpcEndpointConfig,
    SuiGrpcWebEndpointConfig,
    direct_endpoint_redactions,
    hosted_redactions,
)
from .errors import (
    ErpcConfigError,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    ErpcTransportError,
    redact_text,
)
from .types import DEFAULT_REQUEST_OPTIONS, RequestOptions

SUI_GRPC_WEB_CONTENT_TYPE = "application/grpc-web+proto"
_HEADERS = {
    "accept": SUI_GRPC_WEB_CONTENT_TYPE,
    "content-type": SUI_GRPC_WEB_CONTENT_TYPE,
    "x-grpc-web": "1",
}


def _generated_sui_methods() -> tuple[str, ...]:
    """The three methods with projected results, then the other documented paths."""
    contract = cast(dict[str, Any], _RPC_NETWORK_CONTRACT)
    method_sets = {item["methodSetId"]: item for item in contract["methodSets"]}
    projected = {
        item["publicOperation"]: item["wireOperation"]
        for item in method_sets["sui-unary3"]["capabilities"]
    }
    released = [projected[name] for name in ("getServiceInfo", "getObject", "getBalance")]
    return tuple(dict.fromkeys([*released, *method_sets["sui-rpc-v2"]["wireOperations"]]))


SUI_GRPC_WEB_METHODS = _generated_sui_methods()


def _frame_length(body: bytes, offset: int) -> int:
    if offset + 5 > len(body):
        raise ErpcInvalidResponseError("Sui response framing is invalid")
    length = int.from_bytes(body[offset + 1 : offset + 5], "big")
    if offset + 5 + length > len(body):
        raise ErpcInvalidResponseError("Sui response framing is invalid")
    return length


def _valid_header_name(value: str) -> bool:
    return bool(value) and all(
        ("0" <= character <= "9") or ("a" <= character <= "z") or character in "!#$%&'*+-.^_`|~"
        for character in value
    )


def _read_trailer(payload: bytes) -> tuple[str, str]:
    """The gRPC status of a trailer frame and its message, still percent-encoded."""
    if len(payload) > SUI_TRAILER_LIMIT:
        raise ErpcInvalidResponseError("Sui response trailer is too large")
    text: str | None = None
    try:
        text = payload.decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        pass
    if text is None or not text.endswith("\r\n"):
        raise ErpcInvalidResponseError("Sui response trailer is invalid")
    status: str | None = None
    message = ""
    for line in text.split("\r\n")[:-1]:
        separator = line.find(":")
        if separator <= 0:
            raise ErpcInvalidResponseError("Sui response trailer is invalid")
        name = line[:separator]
        value = line[separator + 1 :]
        if not _valid_header_name(name) or any(
            (ord(character) < 0x20 and ord(character) != 0x09) or ord(character) == 0x7F
            for character in value
        ):
            raise ErpcInvalidResponseError("Sui response trailer is invalid")
        if name == "grpc-status":
            if status is not None:
                raise ErpcInvalidResponseError("Sui response status is invalid")
            status = value.strip(" \t")
        elif name == "grpc-message":
            message = value.strip(" \t")
    if status is None:
        raise ErpcInvalidResponseError("Sui response status is missing")
    return status, message


def _split_frames(body: bytes) -> tuple[bytes | None, bytes]:
    """The message, or None when the server sent only a trailer, and the trailer."""
    data: bytes | None = None
    offset = 0
    if body[:1] == b"\x00":
        offset = 5 + _frame_length(body, 0)
        data = body[5:offset]
    if body[offset : offset + 1] != b"\x80":
        raise ErpcInvalidResponseError("Sui response framing is invalid")
    if offset + 5 + _frame_length(body, offset) != len(body):
        raise ErpcInvalidResponseError("Sui response framing is invalid")
    return data, body[offset + 5 :]


def _decode_status_message(value: str) -> str:
    """Percent-decode a gRPC message; one that is not well-formed stays as it is."""
    if re.search(r"%(?![0-9A-Fa-f]{2})", value):
        return value
    try:
        return unquote(value, errors="strict")
    except UnicodeDecodeError:
        return value


async def _read_body(response: httpx.Response) -> bytes:
    chunks: list[bytes] = []
    total = 0
    too_large = False
    failure: ErpcTransportError | None = None
    try:
        async for chunk in response.aiter_bytes():
            if total + len(chunk) > SUI_RESPONSE_LIMIT:
                too_large = True
                break
            total += len(chunk)
            chunks.append(chunk)
    except httpx.HTTPError as error:
        failure = transport_error(error, "Unable to read Sui gRPC-Web response")
    if failure is not None:
        raise failure
    if too_large:
        raise ErpcInvalidResponseError("Sui response is too large")
    return b"".join(chunks)


class SuiGrpcWebTransport(_ServiceTransport):
    """One-attempt streamed Sui gRPC-Web unary transport."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        endpoint: str | None = None,
        direct_endpoint: SuiGrpcWebEndpointConfig | str | None = None,
        headers: Mapping[str, str] | None = None,
        timeout: float = 30.0,
        http_client: httpx.AsyncClient | None = None,
        namespace: str = "sui.grpc",
    ) -> None:
        super().__init__(
            api_key=api_key, timeout=timeout, http_client=http_client, namespace=namespace
        )
        if direct_endpoint is not None:
            config = (
                direct_endpoint
                if isinstance(direct_endpoint, SuiGrpcWebEndpointConfig)
                else SuiGrpcWebEndpointConfig(direct_endpoint, headers or {})
            )
            self._use(
                config.base_url,
                config.headers,
                direct_endpoint_redactions(
                    RpcEndpointConfig(config.base_url, headers=config.headers)
                ),
                _HEADERS,
            )
        elif self._api_key is not None:
            target = endpoint or "https://sui.erpc.global/"
            self._use(
                target,
                headers or {},
                hosted_redactions(self._api_key, headers or {}, target),
                _HEADERS | {"authorization": f"Bearer {self._api_key}"},
                rpc_key=True,
            )

    async def execute(
        self,
        method: str,
        body: bytes,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> bytes:
        """Post one request and return the response message.

        A gRPC status other than 0 is the server's error.
        """
        if method not in SUI_GRPC_WEB_METHODS:
            raise ErpcConfigError("Sui method is not in the accepted unary contract")
        self._ensure_configured()
        if len(body) > 1_048_576:
            raise ErpcConfigError("Sui request exceeds 1 MiB")
        deadline = asyncio.get_running_loop().time() + self._timeout

        async def read(response: httpx.Response) -> tuple[bytes, httpx.Headers]:
            if response.status_code != 200:
                raise await http_error(
                    response, self._redactions, deadline, rpc_key=self._sends_rpc_key
                )
            if response.headers.get("content-type") != SUI_GRPC_WEB_CONTENT_TYPE:
                raise ErpcInvalidResponseError("Sui response content type is invalid")
            return await _read_body(response), response.headers

        request = _send_and_read(
            self._http_client,
            _append_path(self._target, method),
            self._request_headers,
            body,
            read,
            "Unable to reach Sui gRPC-Web endpoint",
        )
        answer, headers = await _run_with_deadline(request, self._timeout, options)
        # A server that fails before the first frame may send the status as HTTP headers.
        if not answer and "grpc-status" in headers:
            self._check_status(headers["grpc-status"], headers.get("grpc-message", ""))
        data, trailer = _split_frames(answer)
        status, message = _read_trailer(trailer)
        self._check_status(status, message)
        if data is None:
            raise ErpcInvalidResponseError("Sui response framing is invalid")
        return data

    def _check_status(self, status: str, message: str) -> None:
        if status == "0":
            return
        if re.fullmatch("[1-9][0-9]{0,8}", status) is None:
            raise ErpcInvalidResponseError("Sui response status is invalid")
        if len(message) > SUI_TRAILER_LIMIT:
            raise ErpcInvalidResponseError("Sui response trailer is too large")
        raise ErpcJsonRpcError(
            int(status), redact_text(_decode_status_message(message), self._redactions)
        )


__all__ = [
    "SUI_GRPC_WEB_CONTENT_TYPE",
    "SUI_GRPC_WEB_METHODS",
    "SuiGrpcWebTransport",
]
