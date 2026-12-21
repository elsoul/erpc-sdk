"""What every documented EVM chain client shares: generic calls and typed results."""

from __future__ import annotations

from abc import ABCMeta
from collections.abc import Callable, Mapping, Sequence
from typing import ClassVar, TypeVar, cast

from .errors import ErpcInvalidResponseError
from .rpc import PendingRpcBatchRequest, PendingRpcRequest, RpcNamespace
from .transport import HttpJsonRpcTransport
from .types import JsonRpcParams, JsonValue, RpcBatchCall

T = TypeVar("T")


def string_result(value: object) -> str:
    if not isinstance(value, str):
        raise ErpcInvalidResponseError()
    return value


def nullable_string_result(value: JsonValue) -> str | None:
    return None if value is None else string_result(value)


def boolean_result(value: object) -> bool:
    if not isinstance(value, bool):
        raise ErpcInvalidResponseError()
    return value


def string_list_result(value: object) -> list[str]:
    if not isinstance(value, list):
        raise ErpcInvalidResponseError()
    return [string_result(item) for item in value]


def json_result(value: JsonValue) -> JsonValue:
    return value


def _json_argument(value: object) -> JsonValue:
    """Copy a caller's mappings and sequences into the types ``json`` encodes."""
    if isinstance(value, Mapping):
        return {key: _json_argument(item) for key, item in value.items()}
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        return [_json_argument(item) for item in value]
    return cast(JsonValue, value)


class DocumentedRpcClient(metaclass=ABCMeta):  # noqa: B024 - only for `register`
    """Base of the generated chain clients."""

    __slots__ = ("_namespace",)
    _wire_methods: ClassVar[tuple[str, ...]] = ()
    _results: ClassVar[Mapping[str, Callable[[JsonValue], object]]] = {}

    def __init__(self, transport: HttpJsonRpcTransport) -> None:
        self._namespace = RpcNamespace(transport, self._wire_methods, parameter_mode="positional")

    @property
    def endpoint(self) -> str:
        return self._namespace.endpoint

    def request(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        *,
        decoder: Callable[[JsonValue], T] | None = None,
    ) -> PendingRpcRequest[T]:
        """Call a documented method by its wire name and check its result as the typed call does.

        A ``decoder`` then receives the checked result.
        """
        check = self._results.get(method, json_result)

        def checked(value: JsonValue) -> T:
            check(value)
            return cast(T, value) if decoder is None else decoder(value)

        return self._namespace.request(method, params, decoder=checked)

    def raw(
        self,
        method: str,
        params: JsonRpcParams | None = None,
        *,
        decoder: Callable[[JsonValue], T] | None = None,
    ) -> PendingRpcRequest[T]:
        """Call any method and return the JSON result unchecked."""
        return self._namespace.raw(method, params, decoder=decoder)

    def batch(self, calls: Sequence[RpcBatchCall]) -> PendingRpcBatchRequest:
        """Send several calls in one HTTP request; results keep the call order."""
        return self._namespace.batch(calls)

    def _call(
        self,
        method: str,
        decoder: Callable[[JsonValue], T],
        params: Sequence[object],
        optional: int = 0,
    ) -> PendingRpcRequest[T]:
        # Only omitted trailing arguments are dropped: one skipped before a given
        # argument is sent as null so that the later one keeps its position.
        end = len(params)
        while end > len(params) - optional and params[end - 1] is None:
            end -= 1
        return self._namespace.request(
            method, [_json_argument(value) for value in params[:end]], decoder=decoder
        )
