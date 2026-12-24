"""Read single values out of a NEAR answer."""

from __future__ import annotations

from types import MappingProxyType
from typing import cast

from .errors import ErpcInvalidResponseError
from .near_references import U64_MAX
from .near_transport import (
    NearJsonValue,
    _NearIntegerToken,
    _ordinary_integer_token,
    _read_nested,
)


def _invalid() -> ErpcInvalidResponseError:
    return ErpcInvalidResponseError("ERPC returned an invalid NEAR response")


def _frozen(value: object) -> object:
    if isinstance(value, _NearIntegerToken):
        return _ordinary_integer_token(value)
    if isinstance(value, dict):
        return MappingProxyType(
            {str(key): cast(NearJsonValue, _frozen(item)) for key, item in value.items()}
        )
    if isinstance(value, list):
        return tuple(_frozen(item) for item in value)
    return value


def _freeze_json(value: object) -> object:
    return _read_nested(_frozen, value)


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
