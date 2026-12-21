"""JSON text whose numbers keep every digit in both directions."""

from __future__ import annotations

import json
import math
from collections.abc import Callable, Mapping
from decimal import Decimal

from .errors import ErpcInvalidResponseError


def _encode(value: object, active: set[int]) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, int):
        return str(int(value))
    if isinstance(value, float) and math.isfinite(value):
        return json.dumps(float(value))
    if isinstance(value, Decimal) and value.is_finite():
        return format(value, "f")
    if not isinstance(value, (Mapping, list, tuple)) or id(value) in active:
        raise ValueError("not a JSON value")
    active.add(id(value))
    try:
        if isinstance(value, Mapping):
            entries: list[str] = []
            for key, item in value.items():
                if not isinstance(key, str):
                    raise ValueError("not a JSON key")
                entries.append(f"{json.dumps(key, ensure_ascii=False)}:{_encode(item, active)}")
            return "{" + ",".join(entries) + "}"
        return "[" + ",".join(_encode(item, active) for item in value) + "]"
    finally:
        active.remove(id(value))


def encode_exact_json(value: object) -> bytes:
    encoded: bytes | None = None
    try:
        encoded = _encode(value, set()).encode("utf-8")
    except (OverflowError, RecursionError, ValueError):
        pass
    if encoded is None:
        # Raised here so that the native error, which may quote the value, is not kept.
        raise ErpcInvalidResponseError("The request is not valid JSON")
    return encoded


def _reject_constant(_: str) -> object:
    raise ValueError("non-finite JSON number")


def parse_exact_json(text: str, parse_int: Callable[[str], object] = int) -> object:
    """Read integers with ``parse_int`` and every other number as ``Decimal``."""
    value: object = None
    failed = False
    try:
        value = json.loads(
            text, parse_int=parse_int, parse_float=Decimal, parse_constant=_reject_constant
        )
    except (ArithmeticError, RecursionError, TypeError, ValueError):
        failed = True
    if failed:
        raise ErpcInvalidResponseError("ERPC returned malformed JSON")
    return value
