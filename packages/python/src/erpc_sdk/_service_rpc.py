"""What the generated Bitcoin, NEAR and TRON HTTP methods share."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable, Iterator, Mapping, Sequence
from typing import Any, Generic, TypeAlias, TypeVar, cast

from ._batch import _value_or_error
from ._documented_rpc import _json_argument
from ._rpc_network_contract_data import RPC_NETWORK_CONTRACT as _RPC_NETWORK_CONTRACT
from ._unsent import _unsent
from .errors import ErpcConfigError, ErpcError, ErpcInvalidResponseError
from .types import DEFAULT_REQUEST_OPTIONS, RequestOptions, RpcBatchCall

T = TypeVar("T")
Item = TypeVar("Item")

# The wire name and the documented type of one parameter, with the caller's value.
Argument: TypeAlias = tuple[str, str, object]
# Turns one value, or None when it was omitted, into the wire parameters it stands for.
Selector: TypeAlias = Callable[[str, Any], Mapping[str, object]]

_OMITTED = object()


class PendingServiceRequest(Generic[T]):
    """An inert request; network I/O begins only when ``send`` is awaited."""

    __slots__ = ("_callback", "_calls")

    def __init__(self, callback: Callable[[RequestOptions], Awaitable[T]]) -> None:
        self._callback = callback
        # Only for `repr`. The client that makes the request sets it.
        self._calls: Sequence[RpcBatchCall] = ()

    def __repr__(self) -> str:
        return _unsent(self, self._calls)

    async def send(self, options: RequestOptions = DEFAULT_REQUEST_OPTIONS) -> T:
        return await self._callback(options)


class PendingBatchableRequest(PendingServiceRequest[T]):
    """A request of a client that also has ``batch``."""

    __slots__ = ("_settle",)

    def __init__(self, callback: Callable[[RequestOptions], Awaitable[T]]) -> None:
        super().__init__(callback)
        # Set by ``batch``. A request of one call has nothing to settle.
        self._settle: Callable[[RequestOptions], Awaitable[Iterable[Any]]] | None = None

    async def send_settled(
        self: PendingBatchableRequest[list[Item]],
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> list[Item | ErpcError]:
        """Send a batch and return, for each call, its value or its ``ErpcError``.

        It raises only when the whole batch fails, for example with an HTTP error.
        """
        if self._settle is None:
            raise ErpcConfigError("Only a batch has settled results; use send for one call")
        return list(await self._settle(options))


def documented_wire_operations(client_contract_id: str) -> tuple[str, ...]:
    """Every wire method of one client, sorted, from the generated contract."""
    contract = cast(dict[str, Any], _RPC_NETWORK_CONTRACT)
    method_sets = {item["methodSetId"]: item for item in contract["methodSets"]}
    client = next(
        item
        for item in contract["clientContracts"]
        if item["clientContractId"] == client_contract_id
    )
    names: set[str] = set()
    for member in method_sets[client["methodSetId"]]["memberMethodSetIds"]:
        method_set = method_sets[member]
        names.update(method_set.get("wireOperations", ()))
        names.update(item["wireOperation"] for item in method_set.get("capabilities", ()))
    return tuple(sorted(names))


def require_method(method: str, documented: Sequence[str] | None = None) -> None:
    if not method:
        raise ErpcConfigError("method must not be empty")
    if documented is not None and method not in documented:
        raise ErpcConfigError(
            f"{method!r} is not in this namespace; use raw for forward-compatible methods"
        )


def _plain_argument(kind: str, value: object) -> object:
    if value is None:
        return _OMITTED
    # A single string is a sequence of strings too, and would be sent as its letters.
    if kind == "string-list" and isinstance(value, str):
        raise ErpcConfigError("A list of strings is required, not one string")
    return _json_argument(value)


def service_params(
    arguments: Sequence[Argument],
    *,
    named: bool = False,
    fixed: Mapping[str, str] | None = None,
    selectors: Mapping[str, Selector] | None = None,
) -> list[object] | dict[str, object]:
    """Build the wire parameters of one documented call.

    A positional call drops omitted trailing arguments and sends null for one
    omitted before a given argument. A named call leaves every omitted argument
    out. A call without parameters sends an empty list.
    """
    if arguments and arguments[0][1] == "body":
        body = arguments[0][2]
        if not isinstance(body, Mapping):
            raise ErpcConfigError("This call takes one JSON object")
        return cast(dict[str, object], _json_argument(body))
    params: dict[str, object] = dict(fixed or {})
    for name, kind, value in arguments:
        select = (selectors or {}).get(kind)
        params.update(
            {name: _plain_argument(kind, value)} if select is None else select(name, value)
        )
    if named and arguments:
        return {name: value for name, value in params.items() if value is not _OMITTED}
    values = list(params.values())
    while values and values[-1] is _OMITTED:
        values.pop()
    return [None if value is _OMITTED else value for value in values]


async def send_batch(
    calls: Sequence[RpcBatchCall],
    *,
    limit: int,
    next_id: Callable[[], int],
    post: Callable[[list[dict[str, object]]], Awaitable[object]],
    id_matches: Callable[[object, int], bool],
    raise_error: Callable[[object], None],
    unwrap: Callable[[object, int], T],
    settled: bool,
) -> Iterator[T | ErpcError]:
    """Send every call in one request and give the result of each, in call order.

    ``raise_error`` raises the JSON-RPC error of a batch the server refused as a whole.
    Unless ``settled``, an answer without one result for every call is refused before
    any of them is read.
    """
    if not calls:
        return iter(())
    if len(calls) > limit:
        raise ErpcInvalidResponseError(f"A batch may contain at most {limit} calls")
    requests: list[dict[str, object]] = []
    for call in calls:
        params = call.get("params")
        requests.append(
            {
                "jsonrpc": "2.0",
                "id": next_id(),
                "method": call["method"],
                "params": [] if params is None else params,
            }
        )
    responses = await post(requests)
    if not isinstance(responses, list):
        raise_error(responses)
        raise ErpcInvalidResponseError("ERPC returned a non-array batch response")
    if not settled and len(responses) != len(requests):
        raise ErpcInvalidResponseError("ERPC returned an incomplete batch response")

    def results() -> Iterator[T | ErpcError]:
        answered = 0
        for request in requests:
            request_id = cast(int, request["id"])
            matches = [response for response in responses if id_matches(response, request_id)]
            answered += len(matches)
            if len(matches) == 1:
                yield _value_or_error(unwrap, matches[0], request_id)
                continue
            error = ErpcInvalidResponseError(
                f"ERPC did not answer batch request id {request_id} exactly once"
            )
            if matches:
                raise error
            yield error
        if answered != len(responses):
            raise ErpcInvalidResponseError("ERPC returned an unexpected batch response id")

    return results()
