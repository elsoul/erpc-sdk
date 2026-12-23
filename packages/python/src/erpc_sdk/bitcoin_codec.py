"""Bounded, exact JSON decoding for the Bitcoin client.

The legacy SDK decoder remains in :mod:`erpc_sdk._http_request`.  This module
is deliberately private to the Bitcoin client so integer, Decimal, duplicate-key,
and resource-limit rules cannot change existing namespaces.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable
from decimal import Decimal, InvalidOperation
from typing import Any, TypeAlias, cast

from ._bitcoin_json import (
    BITCOIN_RESPONSE_LIMITS,
    BitcoinNumberTuple,
    BitcoinPreflightResult,
    BitcoinResponseLimits,
    _BitcoinNumberToken,
    _invalid,
    _parse_document,
    canonicalize_bitcoin_number,
    preflight_bitcoin_json,
)
from ._service_rpc import documented_wire_operations
from .errors import ErpcInvalidResponseError, ErpcJsonRpcError, redact_text, redact_value

BITCOIN_POLICY_ID = "bitcoin-exact-json-v1"
_INTEGER_TOKEN = re.compile(r"^(0|[1-9][0-9]*)$")

BITCOIN_RPC_METHODS = documented_wire_operations("client-bitcoin-rpc")

BitcoinJsonValue: TypeAlias = (
    None | bool | int | Decimal | str | list["BitcoinJsonValue"] | dict[str, "BitcoinJsonValue"]
)


def _decimal_tuple(value: Decimal) -> BitcoinNumberTuple:
    if not value.is_finite():
        raise _invalid()
    sign, digits, exponent = value.as_tuple()
    coefficient = "".join(str(digit) for digit in digits).lstrip("0") or "0"
    if coefficient == "0":
        return BitcoinNumberTuple(0, "0", "0")
    coefficient = coefficient.rstrip("0")
    trailing_zeroes = len(digits) - len(coefficient)
    normalized_exponent = int(exponent) + trailing_zeroes
    if not (
        BITCOIN_RESPONSE_LIMITS.canonical_exponent_min
        <= normalized_exponent
        <= BITCOIN_RESPONSE_LIMITS.canonical_exponent_max
    ):
        raise _invalid()
    return BitcoinNumberTuple(
        -1 if sign else 1,
        coefficient,
        str(normalized_exponent),
    )


def _decimal_from_token(token: _BitcoinNumberToken) -> Decimal:
    conversion_error: ErpcInvalidResponseError | None = None
    try:
        value = Decimal(token.raw)
        if not value.is_finite():
            conversion_error = _invalid()
        elif token.tuple.sign != 0 and value.is_zero():
            conversion_error = _invalid()
        elif _decimal_tuple(value) != token.tuple:
            conversion_error = _invalid()
    except (InvalidOperation, ValueError, TypeError, OverflowError):
        conversion_error = _invalid()
    if conversion_error is not None:
        raise conversion_error
    return value


def as_bitcoin_json(value: object) -> BitcoinJsonValue:
    if isinstance(value, _BitcoinNumberToken):
        if value.integer:
            try:
                return int(value.raw, 10)
            except (TypeError, ValueError, OverflowError):
                raise _invalid() from None
        return _decimal_from_token(value)
    if value is None or isinstance(value, (bool, int, str, Decimal)):
        return cast(BitcoinJsonValue, value)
    if isinstance(value, list):
        return [as_bitcoin_json(item) for item in value]
    if isinstance(value, dict):
        return {key: as_bitcoin_json(item) for key, item in value.items()}
    raise _invalid()


def _response_id(value: object) -> int | str:
    if isinstance(value, _BitcoinNumberToken):
        if not value.integer or _INTEGER_TOKEN.fullmatch(value.raw) is None:
            raise _invalid()
        try:
            return int(value.raw, 10)
        except (TypeError, ValueError, OverflowError):
            raise _invalid() from None
    if isinstance(value, str):
        return value
    raise _invalid()


def as_bitcoin_string(value: object) -> str:
    if not isinstance(value, str):
        raise _invalid()
    return value


def as_bitcoin_block_count(value: object) -> int:
    if not isinstance(value, _BitcoinNumberToken):
        raise _invalid()
    if not value.integer or _INTEGER_TOKEN.fullmatch(value.raw) is None:
        raise _invalid()
    try:
        result = int(value.raw, 10)
    except (TypeError, ValueError, OverflowError):
        raise _invalid() from None
    if result > 18_446_744_073_709_551_615:
        raise _invalid()
    return result


def as_bitcoin_nullable_object(value: object) -> BitcoinJsonValue | None:
    if value is None:
        return None
    converted = as_bitcoin_json(value)
    if not isinstance(converted, dict):
        raise _invalid()
    return converted


BitcoinResultProjector = Callable[[object], Any]


def parse_bitcoin_response(text: str) -> object:
    """Parse one bounded response whose numbers are still their original tokens."""
    preflight_bitcoin_json(text)
    return _parse_document(text)


def bitcoin_response_id_matches(response: object, expected_id: int | str) -> bool:
    if not isinstance(response, dict):
        raise _invalid()
    return _response_id(response.get("id")) == expected_id


def raise_bitcoin_rpc_error(response: object, redactions: Iterable[str] = ()) -> None:
    """Raise the JSON-RPC error of a response that carries one."""
    if not isinstance(response, dict) or response.get("error") is None:
        return
    error = as_bitcoin_json(response["error"])
    if not isinstance(error, dict):
        raise _invalid()
    code = error.get("code")
    message = error.get("message")
    if not isinstance(code, int) or isinstance(code, bool) or not isinstance(message, str):
        raise _invalid()
    credentials = tuple(value for value in redactions if isinstance(value, str))
    data = error.get("data")
    raise ErpcJsonRpcError(
        code,
        redact_text(message, credentials),
        redact_value(data, credentials) if data is not None else None,
    )


def unwrap_bitcoin_response(
    response: object,
    expected_id: int | str,
    *,
    redactions: Iterable[str] = (),
    projector: BitcoinResultProjector | None = None,
) -> Any:
    if not isinstance(response, dict) or not bitcoin_response_id_matches(response, expected_id):
        raise _invalid()
    raise_bitcoin_rpc_error(response, redactions)
    if "result" not in response:
        raise _invalid()
    return (projector or as_bitcoin_json)(response["result"])


def unwrap_bitcoin_rpc_response(
    text: str,
    expected_id: int | str,
    *,
    redactions: Iterable[str] = (),
    projector: BitcoinResultProjector | None = None,
) -> Any:
    """Decode one bounded Bitcoin JSON-RPC envelope without native causes."""

    return unwrap_bitcoin_response(
        parse_bitcoin_response(text), expected_id, redactions=redactions, projector=projector
    )


__all__ = [
    "BITCOIN_POLICY_ID",
    "BITCOIN_RPC_METHODS",
    "BITCOIN_RESPONSE_LIMITS",
    "BitcoinJsonValue",
    "BitcoinNumberTuple",
    "BitcoinPreflightResult",
    "BitcoinResponseLimits",
    "as_bitcoin_block_count",
    "as_bitcoin_json",
    "as_bitcoin_nullable_object",
    "as_bitcoin_string",
    "bitcoin_response_id_matches",
    "canonicalize_bitcoin_number",
    "parse_bitcoin_response",
    "preflight_bitcoin_json",
    "raise_bitcoin_rpc_error",
    "unwrap_bitcoin_response",
    "unwrap_bitcoin_rpc_response",
]
