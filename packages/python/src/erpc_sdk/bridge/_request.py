"""The constants of the reviewed directions, and the checks of single values.

``_capabilities`` checks a whole quote request.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Final, cast

from ._errors import BridgeErrorCode, _fail

ETHEREUM_CHAIN_ID: Final = "eip155:1"
SOLANA_CHAIN_ID: Final = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"
ETHEREUM_NAME: Final = "ethereum"
SOLANA_NAME: Final = "solana"
ETHEREUM_EURC_DEPLOYMENT_ID: Final = "deployment-0011"
SOLANA_EURC_DEPLOYMENT_ID: Final = "deployment-0013"
ETHEREUM_USDC_DEPLOYMENT_ID: Final = "deployment-0008"
SOLANA_USDC_DEPLOYMENT_ID: Final = "deployment-0010"
ETHEREUM_EURC_ADDRESS: Final = "0x1abaea1f7c830bd89acc67ec4af516284b1bc33c"
SOLANA_EURC_ADDRESS: Final = "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr"
ETHEREUM_USDC_ADDRESS: Final = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"
SOLANA_USDC_ADDRESS: Final = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
ETHEREUM_SWIFT_CONTRACT: Final = "0x40ffe85a28dc9993541449464d7529a922142960"
SOLANA_SWIFT_PROGRAM: Final = "mayan34VedncxdK2XobtvWFDXQASUTBXhUVzt2kKgny"
ETHEREUM_FORWARDER: Final = "0x337685fdab40d39bd02028545a4ffa7d287cc3e2"
SOLANA_JUPITER_V6: Final = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"
ETHEREUM_EURC_FORWARDER_SELECTOR: Final = "0x30dedc57"
ETHEREUM_USDC_FORWARDER_SELECTOR: Final = "0xe4269fc4"
ETHEREUM_FORWARDER_SELECTOR: Final = ETHEREUM_EURC_FORWARDER_SELECTOR
MAYAN_USDC_MINT: Final = "A9mUU4qviSctJVPJdBJWkb28deg915LYJKrzQ19ji3FM"
DEFAULT_BUILDER_ENDPOINT: Final = "https://tx-builder.mayan.finance"
DEFAULT_EXPLORER_ENDPOINT: Final = "https://explorer-api.mayan.finance/v3"
DEFAULT_TIMEOUT: Final = 30.0
MAX_RESPONSE_BYTES: Final = 1024 * 1024
MAX_RAW_QUOTE_BYTES: Final = 256 * 1024
MAX_JSON_DEPTH: Final = 32
MAX_QUOTES: Final = 16
UINT64_MAX: Final = (1 << 64) - 1
MAX_SAFE_INTEGER: Final = (1 << 53) - 1
BASE58_ALPHABET: Final = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
BASE58_INDEX: Final = {character: index for index, character in enumerate(BASE58_ALPHABET)}
BASE_DEPENDENCIES: Final = [
    "mayan-hosted-quote-api",
    "mayan-hosted-transaction-builder",
    "mayan-hosted-source-swap-builder",
    "swift-auction-solvers",
    "relayers",
    "wormhole-guardian-messaging",
    "mayan-explorer-indexer",
]
DIRECT_USDC_DEPENDENCIES: Final = [
    "mayan-hosted-quote-api",
    "mayan-hosted-transaction-builder",
    "swift-auction-solvers",
    "relayers",
    "wormhole-guardian-messaging",
    "mayan-explorer-indexer",
]

_EVM_ADDRESS_RE = re.compile(r"0x[0-9a-fA-F]{40}")
_EVM_HASH_RE = re.compile(r"0x[0-9a-fA-F]{64}")
_QUOTE_ID_RE = re.compile(r"0x[0-9a-fA-F]{32}")
_EVM_SIGNATURE_RE = re.compile(r"0x[0-9a-fA-F]{130}")
_HEX_BYTES_RE = re.compile(r"0x[0-9a-fA-F]*")
_POSITIVE_UINT64_RE = re.compile(r"[1-9][0-9]*")
_CANONICAL_UINT64_RE = re.compile(r"(?:0|[1-9][0-9]*)")


def _is_mapping(value: object) -> bool:
    return isinstance(value, Mapping)


def _mapping(value: object, code: BridgeErrorCode) -> Mapping[str, object]:
    if not isinstance(value, Mapping):
        _fail(code)
    result = cast(Mapping[object, object], value)
    if any(not isinstance(key, str) for key in result):
        _fail(code)
    return cast(Mapping[str, object], result)


def _require_string(value: object, code: BridgeErrorCode, *, allow_empty: bool = False) -> str:
    if not isinstance(value, str) or (not allow_empty and not value):
        _fail(code)
    return value


def _exact_keys(
    value: Mapping[str, object], expected: tuple[str, ...], code: BridgeErrorCode
) -> None:
    if set(value) != set(expected) or len(value) != len(expected):
        _fail(code)


def _normalize_evm_address(value: object, code: BridgeErrorCode) -> str:
    address = _require_string(value, code)
    if _EVM_ADDRESS_RE.fullmatch(address) is None or address.lower() == "0x" + "0" * 40:
        _fail(code)
    return address.lower()


def _normalize_positive_uint64(
    value: object, code: BridgeErrorCode
) -> tuple[str, int]:
    source = _require_string(value, code)
    if len(source) > 20 or _POSITIVE_UINT64_RE.fullmatch(source) is None:
        _fail(code)
    parsed = int(source, 10)
    if parsed <= 0 or parsed > UINT64_MAX:
        _fail(code)
    return source, parsed


def _normalize_canonical_uint64(
    value: object, code: BridgeErrorCode
) -> tuple[str, int]:
    source = _require_string(value, code)
    if len(source) > 20 or _CANONICAL_UINT64_RE.fullmatch(source) is None:
        _fail(code)
    parsed = int(source, 10)
    if parsed > UINT64_MAX:
        _fail(code)
    return source, parsed


def _normalize_slippage(value: object, code: BridgeErrorCode) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > 500:
        _fail(code)
    return value


def _strict_equal(left: object, right: object) -> bool:
    if type(left) is not type(right):
        return False
    if isinstance(left, Mapping) and isinstance(right, Mapping):
        if set(left) != set(right):
            return False
        return all(_strict_equal(left[key], right[key]) for key in left)
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(
            _strict_equal(a, b) for a, b in zip(left, right, strict=True)
        )
    return left == right
