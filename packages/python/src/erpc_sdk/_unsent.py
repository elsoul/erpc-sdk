"""What a request prints: a call without ``send`` returns it, and nothing went out yet."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

_SHOWN_METHODS = 3


def _unsent(request: object, calls: Iterable[Any]) -> str:
    """Name the methods of a request and the way to send it, and none of its parameters."""
    methods = list(
        dict.fromkeys(repr(call.get("method")) for call in calls if isinstance(call, Mapping))
    )
    if len(methods) > _SHOWN_METHODS:
        methods[_SHOWN_METHODS:] = ["..."]
    return f"<{type(request).__name__}: await .send() to send {', '.join(methods) or 'it'}>"
