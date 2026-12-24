"""The result of each call in a batch: its value, or the error of that call alone."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable
from typing import Any, ParamSpec, TypeVar

from .errors import ErpcConfigError, ErpcError

P = ParamSpec("P")
T = TypeVar("T")


def _value_or_error(read: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T | ErpcError:
    """Read the answer to one call. Its error is a result too."""
    try:
        return read(*args, **kwargs)
    except ErpcError as error:
        # A traceback would keep the whole answer in memory.
        return error.with_traceback(None)


def _values_or_raise(results: Iterable[T | ErpcError]) -> list[T]:
    """Every value, or the error of the first call that failed."""
    values: list[T] = []
    for result in results:
        if isinstance(result, ErpcError):
            raise result
        values.append(result)
    return values


def _settled_batch(transport: Any) -> Callable[..., Awaitable[Iterable[Any]]]:
    """The method of a transport that gives the result of each call.

    A transport of your own may replace ``batch`` alone, in its class or on one object. The
    method that it inherits would then send the calls in another way than its ``batch``.
    """
    for owner in (transport, *type(transport).__mro__):
        names = getattr(owner, "__dict__", {})
        if "_batch_results" in names:
            results: Callable[..., Awaitable[Iterable[Any]]] = transport._batch_results
            return results
        if "batch" in names:
            break
    raise ErpcConfigError("This transport does not support send_settled")
