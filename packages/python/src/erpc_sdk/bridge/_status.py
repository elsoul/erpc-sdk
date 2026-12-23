"""The request for the status of one order, and its answer."""

from __future__ import annotations

from collections.abc import Mapping
from typing import cast

from ._errors import BridgeErrorCode, _fail
from ._provider_quote import _provider_string
from ._request import (
    _EVM_HASH_RE,
    ETHEREUM_CHAIN_ID,
    SOLANA_CHAIN_ID,
    _exact_keys,
    _mapping,
    _require_string,
)
from ._strict_json import _MISSING, _JsonNode, _object_value
from ._types import MayanSwiftV2Status
from ._wire import _base58_decode


def _normalize_status_request(value: object) -> dict[str, str]:
    request = _mapping(value, BridgeErrorCode.INVALID_ARGUMENT)
    _exact_keys(
        request,
        ("sourceChainId", "sourceTransactionHash"),
        BridgeErrorCode.INVALID_ARGUMENT,
    )
    chain_id = _require_string(request["sourceChainId"], BridgeErrorCode.INVALID_ARGUMENT)
    tx_hash = _require_string(request["sourceTransactionHash"], BridgeErrorCode.INVALID_ARGUMENT)
    if chain_id == ETHEREUM_CHAIN_ID:
        if _EVM_HASH_RE.fullmatch(tx_hash) is None:
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
        return {"sourceChainId": chain_id, "sourceTransactionHash": tx_hash.lower()}
    if chain_id == SOLANA_CHAIN_ID:
        _base58_decode(tx_hash, 64, BridgeErrorCode.INVALID_ARGUMENT)
        return {"sourceChainId": chain_id, "sourceTransactionHash": tx_hash}
    _fail(BridgeErrorCode.UNSUPPORTED_ROUTE)


def _status_from_response(
    root: _JsonNode, raw_text: str, request: Mapping[str, str]
) -> MayanSwiftV2Status:
    if root.object_entries is None or not isinstance(root.value, Mapping):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    provider_client_status = _provider_string(root, "clientStatus")
    if len(provider_client_status) > 128:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    provider_status_value = _object_value(root, "status")
    if (
        provider_status_value is not _MISSING
        and provider_status_value is not None
        and (not isinstance(provider_status_value, str) or len(provider_status_value) > 1024)
    ):
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)
    provider_status = (
        None
        if provider_status_value is _MISSING
        else cast(str | None, provider_status_value)
    )
    state = {
        "INPROGRESS": "in-progress",
        "COMPLETED": "completed",
        "REFUNDED": "refunded",
    }.get(provider_client_status, "unknown")
    return {
        "statusKind": "mayan-explorer-index",
        "providerId": "mayan-swift-v2",
        "sourceChainId": request["sourceChainId"],
        "sourceTransactionHash": request["sourceTransactionHash"],
        "state": state,
        "providerClientStatus": provider_client_status,
        "providerStatus": provider_status,
        "statusVerification": "provider-indexed-not-locally-verified",
        "rawProviderStatusJson": raw_text,
    }
