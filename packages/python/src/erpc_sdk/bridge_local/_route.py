"""The direction of a local build, its raw JSON values, and exact decimal amounts."""

from __future__ import annotations

import math
import struct
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, cast

from ..bridge._capabilities import _BRIDGE_CAPABILITIES
from ..bridge._errors import BridgeError, BridgeErrorCode
from ..bridge._provider_quote import _provider_address_matches
from ..bridge._quote import _validate_normalized_quote_shape
from ..bridge._request import ETHEREUM_CHAIN_ID, _strict_equal
from ..bridge._strict_json import _MISSING, _JsonNode, _parse_provider_response
from ..token_catalog import get_token_deployment
from ._address import _uint64
from ._encoding import _local_invalid
from ._types import PLAIN_DECIMAL_RE, UINT64_MAX


@dataclass(frozen=True, slots=True)
class _LocalCapability:
    row: Mapping[str, object]
    is_usdc: bool

    @property
    def capability_id(self) -> str:
        return cast(str, self.row["bridgeCapabilityId"])

    @property
    def source_chain_id(self) -> str:
        return cast(str, self.row["sourceChainId"])

    @property
    def destination_chain_id(self) -> str:
        return cast(str, self.row["destinationChainId"])

    @property
    def source_token_deployment_id(self) -> str:
        return cast(str, self.row["sourceTokenDeploymentId"])

    @property
    def destination_token_deployment_id(self) -> str:
        return cast(str, self.row["destinationTokenDeploymentId"])

    @property
    def source_token_address(self) -> str:
        return cast(str, self.row["sourceTokenAddress"])

    @property
    def destination_token_address(self) -> str:
        return cast(str, self.row["destinationTokenAddress"])

    @property
    def source_usdc_address(self) -> str:
        return cast(str, self.row["sourceUsdcAddress"])

    @property
    def source_usdc_deployment_id(self) -> str:
        return cast(str, self.row["sourceUsdcDeploymentId"])

    @property
    def source_name(self) -> str:
        return cast(str, self.row["sourceProviderChainName"])

    @property
    def destination_name(self) -> str:
        return cast(str, self.row["destinationProviderChainName"])

    @property
    def source_provider_chain_id(self) -> int:
        return cast(int, self.row["sourceProviderChainId"])

    @property
    def destination_provider_chain_id(self) -> int:
        return cast(int, self.row["destinationProviderChainId"])

    @property
    def source_wormhole_chain_id(self) -> int:
        return cast(int, self.row["sourceWormholeChainId"])

    @property
    def destination_wormhole_chain_id(self) -> int:
        return cast(int, self.row["destinationWormholeChainId"])

    @property
    def swift_contract(self) -> str:
        return cast(str, self.row["swiftContract"])

    @property
    def dependencies(self) -> list[str]:
        return [cast(str, item) for item in cast(list[object], self.row["dependencies"])]


def _route_for_quote(quote: Mapping[str, object]) -> _LocalCapability:
    source_chain = quote.get("sourceChainId")
    destination_chain = quote.get("destinationChainId")
    source_token = quote.get("sourceTokenDeploymentId")
    destination_token = quote.get("destinationTokenDeploymentId")
    if not all(
        isinstance(value, str)
        for value in (source_chain, destination_chain, source_token, destination_token)
    ):
        _local_invalid()
    for row in _BRIDGE_CAPABILITIES:
        if (
            row.get("sourceChainId") == source_chain
            and row.get("destinationChainId") == destination_chain
            and row.get("sourceTokenDeploymentId") == source_token
            and row.get("destinationTokenDeploymentId") == destination_token
        ):
            capability_id = row.get("bridgeCapabilityId")
            if not isinstance(capability_id, str):
                _local_invalid()
            return _LocalCapability(row, "-usdc-" in capability_id)
    _local_invalid()


def _provider_standard(chain_id: str) -> Literal["erc20", "spl"]:
    return "erc20" if chain_id == ETHEREUM_CHAIN_ID else "spl"


def _assert_catalog_token(
    deployment_id: str,
    chain_id: str,
    address: str,
    standard: str,
) -> None:
    token = get_token_deployment(deployment_id)
    if token is None or token.address is None:
        _local_invalid()
    address_matches = (
        token.address.lower() == address.lower()
        if chain_id == ETHEREUM_CHAIN_ID
        else token.address == address
    )
    if not (
        token.deployment_id == deployment_id
        and token.chain_id == chain_id
        and address_matches
        and token.standard == standard
        and token.decimals == 6
        and token.status == "active"
    ):
        _local_invalid()


def _local_json_object(text: str) -> tuple[_JsonNode, Mapping[str, object]]:
    try:
        root = _parse_provider_response(text)
    except BridgeError:
        _local_invalid()
    if root.object_entries is None or not isinstance(root.value, Mapping):
        _local_invalid()
    return root, cast(Mapping[str, object], root.value)


def _node_value(root: _JsonNode, key: str) -> object:
    if root.object_entries is None:
        _local_invalid()
    child = root.object_entries.get(key)
    return child.value if child is not None else _MISSING


def _required_node(root: _JsonNode, key: str) -> _JsonNode:
    if root.object_entries is None:
        _local_invalid()
    child = root.object_entries.get(key)
    if child is None:
        _local_invalid()
    return child


def _raw_number_lexeme(root: _JsonNode, key: str) -> str:
    child = _required_node(root, key)
    if child.raw_number is None:
        _local_invalid()
    return child.raw_number


def _raw_number_zero(value: object) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, (int, float)):
        return math.isfinite(float(value)) and value == 0
    return value == "0"


def _raw_integer_is(value: object, expected: int) -> bool:
    return type(value) is int and value == expected


def _raw_uint64(raw: Mapping[str, object], key: str, *, required: bool = True) -> int:
    value = raw.get(key, _MISSING)
    if value is _MISSING and not required:
        return 0
    return _uint64(value, positive=False)


def _raw_optional_bounded_integer(
    raw: Mapping[str, object], key: str, maximum: int
) -> int | None:
    value = raw.get(key, _MISSING)
    if value is _MISSING:
        return None
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not math.isfinite(float(value))
        or value < 0
        or int(value) != value
        or int(value) > maximum
    ):
        _local_invalid()
    return int(value)


def _raw_address_equals(value: object, expected: str) -> bool:
    return _provider_address_matches(value, expected)


def _validate_local_route(quote: object) -> _LocalCapability:
    if not isinstance(quote, Mapping):
        _local_invalid()
    quote_mapping = cast(Mapping[str, object], quote)
    route = _route_for_quote(quote_mapping)
    if route.row.get("providerId") != "mayan-swift-v2" or route.row.get("status") != "active":
        _local_invalid()
    _assert_catalog_token(
        route.source_token_deployment_id,
        route.source_chain_id,
        route.source_token_address,
        cast(str, route.row["sourceTokenStandard"]),
    )
    _assert_catalog_token(
        route.destination_token_deployment_id,
        route.destination_chain_id,
        route.destination_token_address,
        cast(str, route.row["destinationTokenStandard"]),
    )
    _assert_catalog_token(
        route.source_usdc_deployment_id,
        route.source_chain_id,
        route.source_usdc_address,
        cast(str, route.row["sourceUsdcStandard"]),
    )
    try:
        normalized = _validate_normalized_quote_shape(
            quote_mapping, BridgeErrorCode.LOCAL_PLAN_INVALID
        )
    except BridgeError:
        _local_invalid()
    if not _strict_equal(dict(quote_mapping), dict(normalized)):
        _local_invalid()
    return route


def _extract_raw_number_lexeme(text: str, root: _JsonNode, key: str) -> str:
    return _raw_number_lexeme(root, key)


@dataclass(frozen=True, slots=True)
class _ExactDecimal:
    source: str
    integer: int
    scale: int


def _parse_plain_decimal(value: str) -> _ExactDecimal:
    if PLAIN_DECIMAL_RE.fullmatch(value) is None:
        _local_invalid()
    separator = value.find(".")
    integer_part = value if separator < 0 else value[:separator]
    fractional_part = "" if separator < 0 else value[separator + 1 :]
    integer = int(integer_part, 10)
    kept_fraction = fractional_part[:6].ljust(6, "0")
    result = integer * 1_000_000 + int(kept_fraction or "0", 10)
    if result <= 0 or result > UINT64_MAX:
        _local_invalid()
    return _ExactDecimal(value, result, len(fractional_part))


def _binary64_rounded_decimal_units(value: str) -> int:
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        _local_invalid()
    if not math.isfinite(number) or number <= 0:
        _local_invalid()
    encoded = int.from_bytes(struct.pack(">d", number), "big")
    exponent = (encoded >> 52) & 0x7FF
    fraction = encoded & ((1 << 52) - 1)
    mantissa = fraction if exponent == 0 else (1 << 52) | fraction
    binary_exponent = -1074 if exponent == 0 else exponent - 1023 - 52
    numerator = mantissa * 10_000_000
    denominator = 1
    if binary_exponent >= 0:
        numerator <<= binary_exponent
    else:
        denominator <<= -binary_exponent
    rounded, remainder = divmod(numerator, denominator)
    if remainder * 2 >= denominator:
        rounded += 1
    result = rounded // 10
    if result <= 0 or result > UINT64_MAX:
        _local_invalid()
    return result


def _exact_intermediate_amount(raw: str, direct: bool, amount_in: str) -> str:
    decimal = _parse_plain_decimal(raw)
    exact = decimal.integer
    if direct:
        if exact != _uint64(amount_in, positive=True):
            _local_invalid()
        return str(exact)
    if _binary64_rounded_decimal_units(raw) != exact:
        _local_invalid()
    return str(exact)


def _validate_destination_minimum_compatibility(
    root: _JsonNode, canonical_value: str
) -> None:
    """Bind the raw provider decimal to the canonical destination minimum.

    The provider's decimal lexeme is part of the signed quote.  Rebuilding a
    decimal from the already-normalized base-unit string would only validate
    our own DTO, so both the exact six-decimal floor and the pinned binary64
    compatibility conversion are checked against the raw lexeme here.
    """

    units = _uint64(canonical_value, positive=True)
    raw_lexeme = _raw_number_lexeme(root, "minAmountOut")
    exact = _parse_plain_decimal(raw_lexeme).integer
    if exact != units or _binary64_rounded_decimal_units(raw_lexeme) != units:
        _local_invalid()
