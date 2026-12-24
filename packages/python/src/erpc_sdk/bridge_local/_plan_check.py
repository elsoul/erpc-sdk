"""Check a fetched source swap, and a plan the caller hands back."""

from __future__ import annotations

import copy
from collections.abc import Mapping
from typing import cast

from ..bridge._request import (
    ETHEREUM_CHAIN_ID,
    SOLANA_CHAIN_ID,
    SOLANA_SWIFT_PROGRAM,
    _strict_equal,
)
from ..bridge._strict_json import _MISSING
from ._address import (
    _associated_token_address,
    _canonical_solana_address,
    _find_program_address,
    _normalize_evm_address,
)
from ._encoding import _hex_to_bytes, _local_invalid, _sha256_hex, _write_uint16_le
from ._order import _ParsedSourceQuote, _plan_hash
from ._route import _local_json_object, _LocalCapability
from ._source_swap_check import (
    _instruction_from_raw,
    _validate_ata_setup,
    _validate_compute_instructions,
    _validate_jupiter_instruction,
)
from ._types import (
    EVM_SOURCE_SWAP_SELECTOR,
    HEX_BYTES_RE,
    MAX_LOOKUP_TABLES,
    MAX_ROUTER_CALLDATA_BYTES,
    MayanSwiftV2LocalSourceSwapPlan,
    MayanSwiftV2SourceSwapPlan,
)


def _validate_source_swap_envelope(
    quote: Mapping[str, object],
    route: _LocalCapability,
    raw: Mapping[str, object],
    state_address: str,
    state_token_account: str,
    swapper_address: str,
    minimum_intermediate_amount: str,
) -> MayanSwiftV2LocalSourceSwapPlan:
    if route.is_usdc:
        _local_invalid()
    if route.source_chain_id == ETHEREUM_CHAIN_ID:
        if set(raw) != {"swapRouterAddress", "swapRouterCalldata"}:
            _local_invalid()
        router_address = _normalize_evm_address(raw.get("swapRouterAddress"))
        source_swap = quote.get("sourceSwap")
        if not isinstance(source_swap, Mapping):
            _local_invalid()
        if (
            source_swap.get("routerAddress") != router_address
            or source_swap.get("routerKind") != "provider-selected-evm"
        ):
            _local_invalid()
        calldata = raw.get("swapRouterCalldata")
        if not isinstance(calldata, str) or HEX_BYTES_RE.fullmatch(calldata) is None:
            _local_invalid()
        if (
            calldata == "0x"
            or not calldata.lower().startswith(EVM_SOURCE_SWAP_SELECTOR)
            or len(_hex_to_bytes(calldata)) > MAX_ROUTER_CALLDATA_BYTES
        ):
            _local_invalid()
        return {
            "kind": "evm-router",
            "routerAddress": router_address,
            "calldata": calldata.lower(),
            "rawResponseSha256": "",
            "rawProviderSourceSwapJson": "",
        }
    token_ledger = raw.get("tokenLedgerInstruction", _MISSING)
    if token_ledger is not _MISSING and token_ledger is not None:
        _local_invalid()
    compute_value = raw.get("computeBudgetInstructions")
    setup_value = raw.get("setupInstructions")
    swap_value = raw.get("swapInstruction", _MISSING)
    if not isinstance(compute_value, list) or not isinstance(setup_value, list):
        _local_invalid()
    if swap_value is _MISSING or swap_value is None:
        _local_invalid()
    cleanup = raw.get("cleanupInstruction", _MISSING)
    if cleanup is not _MISSING and cleanup is not None:
        _local_invalid()
    other = raw.get("otherInstructions")
    if not isinstance(other, list) or other:
        _local_invalid()
    simulation_error = raw.get("simulationError", _MISSING)
    if simulation_error is not _MISSING and simulation_error is not None:
        _local_invalid()
    separate_swap = raw.get("separateSwapTx", _MISSING)
    if separate_swap not in (_MISSING, None) and separate_swap is not False:
        _local_invalid()
    jito = raw.get("jito", _MISSING)
    if jito not in (_MISSING, None) and jito is not False:
        _local_invalid()
    compute = [_instruction_from_raw(item) for item in compute_value]
    setup = [_instruction_from_raw(item) for item in setup_value]
    swap = _instruction_from_raw(swap_value)
    _validate_compute_instructions(compute)
    _validate_ata_setup(
        setup,
        swapper_address,
        state_address,
        route.source_usdc_address,
    )
    _validate_jupiter_instruction(
        swap,
        route,
        quote,
        state_token_account,
        swapper_address,
        minimum_intermediate_amount,
        raw,
    )
    signer_keys = {
        account["pubkey"]
        for instruction in (*compute, *setup, swap)
        for account in instruction["accounts"]
        if account["isSigner"]
    }
    if signer_keys != {swapper_address}:
        _local_invalid()
    provider_alts = raw.get("addressLookupTableAddresses")
    if not isinstance(provider_alts, list) or len(provider_alts) > MAX_LOOKUP_TABLES:
        _local_invalid()
    if any(
        not isinstance(address, str)
        or _canonical_solana_address(address) != address
        for address in provider_alts
    ):
        _local_invalid()
    priority_fee = raw.get("prioritizationFeeLamports", _MISSING)
    if priority_fee is not _MISSING and (
        isinstance(priority_fee, bool)
        or not isinstance(priority_fee, int)
        or priority_fee < 0
    ):
        _local_invalid()
    compute_limit = raw.get("computeUnitLimit", _MISSING)
    if compute_limit is not _MISSING and (
        isinstance(compute_limit, bool)
        or not isinstance(compute_limit, int)
        or not 0 <= compute_limit <= 1_400_000
    ):
        _local_invalid()
    return {
        "kind": "solana-jupiter-v6",
        "instructions": [*compute, *setup, swap],
        "addressLookupTableAddresses": [cast(str, address) for address in provider_alts],
        "rawResponseSha256": "",
        "rawProviderSourceSwapJson": "",
    }


def _exact_keys(value: object, expected: set[str]) -> bool:
    return isinstance(value, Mapping) and set(value) == expected


def _validate_plan(
    request: Mapping[str, object],
    route: _LocalCapability,
    parsed_quote: _ParsedSourceQuote,
    plan: object,
    raw_quote_sha256: str,
    order_hash: str,
    binding: str,
    swapper_address: str,
    destination_address: str,
) -> MayanSwiftV2SourceSwapPlan:
    expected_keys = {
        "planKind",
        "providerId",
        "capabilityId",
        "sourceChainId",
        "destinationChainId",
        "sourceTokenDeploymentId",
        "destinationTokenDeploymentId",
        "quoteId",
        "rawQuoteSha256",
        "orderNonce",
        "swapperAddress",
        "destinationAddress",
        "orderHash",
        "quoteBindingHash",
        "minimumIntermediateAmount",
        "sourceSwap",
        "planHash",
    }
    if not _exact_keys(plan, expected_keys):
        _local_invalid()
    result = cast(Mapping[str, object], plan)
    request_quote = request.get("quote")
    if not isinstance(request_quote, Mapping):
        _local_invalid()
    request_quote_mapping = cast(Mapping[str, object], request_quote)
    expected_pairs = {
        "planKind": "mayan-swift-v2-local-source-swap",
        "providerId": "mayan-swift-v2",
        "capabilityId": route.capability_id,
        "sourceChainId": route.source_chain_id,
        "destinationChainId": route.destination_chain_id,
        "sourceTokenDeploymentId": route.source_token_deployment_id,
        "destinationTokenDeploymentId": route.destination_token_deployment_id,
        "quoteId": request_quote_mapping.get("quoteId"),
        "rawQuoteSha256": raw_quote_sha256,
        "orderNonce": request.get("orderNonce"),
        "swapperAddress": swapper_address,
        "destinationAddress": destination_address,
        "orderHash": order_hash,
        "quoteBindingHash": binding,
        "minimumIntermediateAmount": parsed_quote.minimum_intermediate_amount,
    }
    if any(result.get(key) != value for key, value in expected_pairs.items()):
        _local_invalid()
    source_swap = result.get("sourceSwap")
    if not isinstance(source_swap, Mapping):
        _local_invalid()
    normalized_source_swap: Mapping[str, object]
    if route.is_usdc:
        if not _exact_keys(source_swap, {"kind"}) or source_swap.get("kind") != "none":
            _local_invalid()
        normalized_source_swap = {"kind": "none"}
    else:
        state_address = ""
        state_token_account = ""
        if route.source_chain_id == SOLANA_CHAIN_ID:
            state_address = _find_program_address(
                (b"STATE_SOURCE", _hex_to_bytes(order_hash), _write_uint16_le(2)),
                SOLANA_SWIFT_PROGRAM,
            )[0]
            state_token_account = _associated_token_address(
                state_address, route.source_usdc_address, True
            )
        raw_source_text = source_swap.get("rawProviderSourceSwapJson")
        if not isinstance(raw_source_text, str):
            _local_invalid()
        _, raw_source = _local_json_object(raw_source_text)
        expected_source_swap = _validate_source_swap_envelope(
            request_quote_mapping,
            route,
            raw_source,
            state_address,
            state_token_account,
            swapper_address,
            parsed_quote.minimum_intermediate_amount,
        )
        expected_with_blanks = {
            key: value
            for key, value in source_swap.items()
            if key not in {"rawResponseSha256", "rawProviderSourceSwapJson"}
        }
        expected_source_swap_blanks = {
            key: value
            for key, value in expected_source_swap.items()
            if key not in {"rawResponseSha256", "rawProviderSourceSwapJson"}
        }
        if not _strict_equal(expected_with_blanks, expected_source_swap_blanks):
            _local_invalid()
        if source_swap.get("rawResponseSha256") != _sha256_hex(raw_source_text):
            _local_invalid()
        normalized_source_swap = source_swap
    if result.get("planHash") != _plan_hash(binding, normalized_source_swap):
        _local_invalid()
    return cast(MayanSwiftV2SourceSwapPlan, copy.deepcopy(dict(result)))
