"""Check a quote request and an execution request before the first RPC call."""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from typing import Final

from ..dex_catalog import DEX_CHAIN_IDS, get_dex_deployment, get_pool_definition
from ..token_catalog import get_token_deployment
from ._abi import _EVM_ADDRESS, _UINT256_MAX, _as_mapping, _ensure_uint256
from ._capabilities import SUPPORTED_QUOTE_ADAPTER, _matches_supported_quote_capability
from ._errors import (
    SwapExecutionErrorCode,
    SwapQuoteError,
    SwapQuoteErrorCode,
    _execution_fail,
    _fail,
)
from ._types import (
    _ExecutionRequestSnapshot,
    _Freshness,
    _NormalizedExecutionRequest,
    _NormalizedRequest,
)

_DEFAULT_FRESHNESS = _Freshness(120, 3, 5)
_UINT256_DECIMAL = re.compile(r"[1-9][0-9]*")
_OPAQUE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]*")
_KNOWN_CHAIN_IDS: Final[frozenset[str]] = frozenset(
    {DEX_CHAIN_IDS["ethereum"], DEX_CHAIN_IDS["solana"], DEX_CHAIN_IDS["avalancheC"]}
)
_EXECUTION_REQUEST_KEYS: Final[frozenset[str]] = frozenset(
    {
        "chainId",
        "poolDefinitionId",
        "inputTokenDeploymentId",
        "outputTokenDeploymentId",
        "amountIn",
        "freshness",
        "sender",
        "recipient",
        "slippageBps",
        "deadline",
    }
)
_EXECUTION_QUOTE_KEYS: Final[tuple[str, ...]] = (
    "chainId",
    "poolDefinitionId",
    "inputTokenDeploymentId",
    "outputTokenDeploymentId",
    "amountIn",
    "freshness",
)


def _parse_amount(value: str) -> int:
    if len(value) > 78 or _UINT256_DECIMAL.fullmatch(value) is None:
        _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)
    try:
        parsed = int(value, 10)
    except ValueError:
        _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)
    if parsed <= 0:
        _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)
    return _ensure_uint256(parsed, SwapQuoteErrorCode.INVALID_ARGUMENT)


def _normalize_freshness(value: object) -> _Freshness:
    if value is None:
        _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)
    if value is _MISSING:
        return _DEFAULT_FRESHNESS
    mapping = _as_mapping(value)
    if mapping is None:
        _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)
    allowed = {"maxBlockAgeSeconds", "maxBlockLag", "maxClockSkewSeconds"}
    if any(key not in allowed for key in mapping):
        _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)
    ranges = {
        "maxBlockAgeSeconds": (0, 86400, _DEFAULT_FRESHNESS.max_block_age_seconds),
        "maxBlockLag": (0, 1024, _DEFAULT_FRESHNESS.max_block_lag),
        "maxClockSkewSeconds": (0, 300, _DEFAULT_FRESHNESS.max_clock_skew_seconds),
    }
    normalized: dict[str, int] = {}
    for key, (minimum, maximum, default) in ranges.items():
        current = mapping[key] if key in mapping else default
        if isinstance(current, bool) or not isinstance(current, int):
            _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)
        if current < minimum or current > maximum:
            _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)
        normalized[key] = current
    return _Freshness(
        max_block_age_seconds=normalized["maxBlockAgeSeconds"],
        max_block_lag=normalized["maxBlockLag"],
        max_clock_skew_seconds=normalized["maxClockSkewSeconds"],
    )


_MISSING = object()


def _normalize_request(request: object) -> _NormalizedRequest:
    mapping = _as_mapping(request)
    if mapping is None:
        _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)
    allowed = {
        "chainId",
        "poolDefinitionId",
        "inputTokenDeploymentId",
        "outputTokenDeploymentId",
        "amountIn",
        "freshness",
    }
    if any(key not in allowed for key in mapping):
        _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)

    required = (
        "chainId",
        "poolDefinitionId",
        "inputTokenDeploymentId",
        "outputTokenDeploymentId",
        "amountIn",
    )
    values: dict[str, str] = {}
    for key in required:
        current = mapping.get(key)
        if not isinstance(current, str) or not current or current.strip() != current:
            _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)
        values[key] = current
    for key in ("poolDefinitionId", "inputTokenDeploymentId", "outputTokenDeploymentId"):
        if _OPAQUE_ID.fullmatch(values[key]) is None:
            _fail(SwapQuoteErrorCode.INVALID_ARGUMENT)

    freshness_value = mapping["freshness"] if "freshness" in mapping else _MISSING
    freshness = _normalize_freshness(freshness_value)
    amount_in = _parse_amount(values["amountIn"])
    chain_id = values["chainId"]
    if chain_id not in _KNOWN_CHAIN_IDS:
        _fail(SwapQuoteErrorCode.UNSUPPORTED_CHAIN)

    pool = get_pool_definition(values["poolDefinitionId"])
    if pool is None:
        _fail(SwapQuoteErrorCode.UNKNOWN_POOL)
    if pool.chain_id != chain_id:
        _fail(SwapQuoteErrorCode.CHAIN_MISMATCH)
    if pool.status != "active":
        _fail(SwapQuoteErrorCode.INVALID_POOL_STATE)
    dex = get_dex_deployment(pool.dex_deployment_id)
    if dex is None or dex.status != "active":
        _fail(SwapQuoteErrorCode.INVALID_POOL_STATE)

    input_token = get_token_deployment(values["inputTokenDeploymentId"])
    if input_token is None:
        _fail(SwapQuoteErrorCode.UNKNOWN_TOKEN)
    output_token = get_token_deployment(values["outputTokenDeploymentId"])
    if output_token is None:
        _fail(SwapQuoteErrorCode.UNKNOWN_TOKEN)
    if input_token.chain_id != chain_id or output_token.chain_id != chain_id:
        _fail(SwapQuoteErrorCode.CHAIN_MISMATCH)
    for token in (input_token, output_token):
        if token.status != "active":
            _fail(SwapQuoteErrorCode.TOKEN_NOT_ACTIVE)
    # Classic SPL records reach the adapter gate. Native and Token-2022
    # records fail before any address or RPC work.
    for token in (input_token, output_token):
        if token.standard not in {"erc20", "spl-token"}:
            _fail(SwapQuoteErrorCode.UNSUPPORTED_TOKEN_STANDARD)
    if values["inputTokenDeploymentId"] == values["outputTokenDeploymentId"]:
        _fail(SwapQuoteErrorCode.POOL_TOKEN_MISMATCH)
    wanted = tuple(sorted((values["inputTokenDeploymentId"], values["outputTokenDeploymentId"])))
    actual = tuple(sorted((pool.token0_deployment_id, pool.token1_deployment_id)))
    if wanted != actual:
        _fail(SwapQuoteErrorCode.POOL_TOKEN_MISMATCH)
    if pool.adapter.kind != SUPPORTED_QUOTE_ADAPTER or dex.adapter_kind != SUPPORTED_QUOTE_ADAPTER:
        _fail(SwapQuoteErrorCode.UNSUPPORTED_ADAPTER)
    if input_token.standard != "erc20" or output_token.standard != "erc20":
        _fail(SwapQuoteErrorCode.UNSUPPORTED_TOKEN_STANDARD)
    if not _matches_supported_quote_capability(pool, dex, input_token, output_token):
        _fail(SwapQuoteErrorCode.UNSUPPORTED_TOKEN)

    # Only immutable scalar copies are retained after validation. This keeps a
    # caller mutating the request mapping while awaits are in progress from
    # changing the quote or its result.
    return _NormalizedRequest(
        chain_id=chain_id,
        pool_definition_id=values["poolDefinitionId"],
        input_token_deployment_id=values["inputTokenDeploymentId"],
        output_token_deployment_id=values["outputTokenDeploymentId"],
        amount_in_text=values["amountIn"],
        amount_in=amount_in,
        freshness=freshness,
        pool=pool,
        dex=dex,
        input_token=input_token,
        output_token=output_token,
    )


def _snapshot_execution_request(request: object) -> _ExecutionRequestSnapshot:
    mapping = _as_mapping(request)
    if mapping is None or any(
        not isinstance(key, str) or key not in _EXECUTION_REQUEST_KEYS for key in mapping
    ):
        _execution_fail(SwapExecutionErrorCode.INVALID_ARGUMENT)

    quote_request: dict[str, object] = {}
    for key in _EXECUTION_QUOTE_KEYS:
        value = mapping.get(key, _MISSING)
        if value is _MISSING:
            continue
        # Freshness is the only request value that is itself a mapping. Copy it
        # synchronously so mutations while RPC is in flight cannot affect the
        # quote's validation or freshness policy.
        if key == "freshness" and isinstance(value, Mapping):
            value = dict(value)
        quote_request[key] = value

    return _ExecutionRequestSnapshot(
        quote_request=quote_request,
        sender=mapping.get("sender", _MISSING),
        recipient=mapping.get("recipient", _MISSING),
        slippage_bps=mapping.get("slippageBps", _MISSING),
        deadline=mapping.get("deadline", _MISSING),
    )


def _normalize_execution_address(value: object) -> str:
    if not isinstance(value, str) or _EVM_ADDRESS.fullmatch(value) is None:
        _execution_fail(SwapExecutionErrorCode.INVALID_ARGUMENT)
    normalized = value.lower()
    if normalized == "0x" + "0" * 40:
        _execution_fail(SwapExecutionErrorCode.INVALID_ARGUMENT)
    return normalized


def _normalize_execution_slippage(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > 9999:
        _execution_fail(SwapExecutionErrorCode.INVALID_ARGUMENT)
    return value


def _parse_execution_deadline(value: object) -> tuple[str, int]:
    if (
        not isinstance(value, str)
        or len(value) > 78
        or _UINT256_DECIMAL.fullmatch(value) is None
    ):
        _execution_fail(SwapExecutionErrorCode.INVALID_ARGUMENT)
    try:
        parsed = int(value, 10)
    except ValueError:
        _execution_fail(SwapExecutionErrorCode.INVALID_ARGUMENT)
    if parsed <= 0 or parsed > _UINT256_MAX:
        _execution_fail(SwapExecutionErrorCode.INVALID_ARGUMENT)
    return value, parsed


def _normalize_execution_request(
    request: object,
    current_clock: Callable[[], int],
) -> _NormalizedExecutionRequest:
    snapshot = _snapshot_execution_request(request)
    sender = _normalize_execution_address(snapshot.sender)
    recipient = _normalize_execution_address(snapshot.recipient)
    slippage_bps = _normalize_execution_slippage(snapshot.slippage_bps)
    deadline, deadline_value = _parse_execution_deadline(snapshot.deadline)

    # Reject an already-expired deadline before the first RPC. The quote block
    # timestamp and completion clock are checked again after their reads.
    now = current_clock()
    if deadline_value <= now:
        _execution_fail(SwapExecutionErrorCode.INVALID_ARGUMENT)

    try:
        normalized = _normalize_request(snapshot.quote_request)
    except SwapQuoteError as error:
        if error.code in {
            SwapQuoteErrorCode.UNKNOWN_POOL,
            SwapQuoteErrorCode.UNSUPPORTED_ADAPTER,
            SwapQuoteErrorCode.UNSUPPORTED_TOKEN,
            SwapQuoteErrorCode.UNSUPPORTED_TOKEN_STANDARD,
        }:
            _execution_fail(SwapExecutionErrorCode.UNSUPPORTED_EXECUTION)
        raise

    return _NormalizedExecutionRequest(
        normalized=normalized,
        sender=sender,
        recipient=recipient,
        slippage_bps=slippage_bps,
        deadline=deadline,
        deadline_value=deadline_value,
    )
