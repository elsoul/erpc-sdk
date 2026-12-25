"""Build the unsigned transaction of a plan."""

from __future__ import annotations

from collections.abc import Mapping
from typing import cast

from ..bridge._errors import BridgeError, BridgeErrorCode, _fail
from ..bridge._request import (
    ETHEREUM_CHAIN_ID,
    ETHEREUM_FORWARDER,
    SOLANA_CHAIN_ID,
    SOLANA_JUPITER_V6,
    SOLANA_SWIFT_PROGRAM,
)
from ..bridge._types import MayanSwiftV2Quote, MayanSwiftV2UnsignedTransaction
from ..types import DEFAULT_REQUEST_OPTIONS, RequestOptions
from ._address import (
    _associated_token_address,
    _find_program_address,
    _normalize_local_address,
    _uint64,
)
from ._encoding import _clone_json, _hex_to_bytes, _local_invalid, _sha256_hex, _write_uint16_le
from ._evidence import _fetch_source_rpc
from ._evm_order import _build_evm_order_call
from ._order import _check_deadline, _hash_order, _parse_source_quote, _quote_binding_hash
from ._plan import _context_mapping, _revalidate_local_quote
from ._plan_check import _validate_plan
from ._route import (
    _LocalCapability,
    _validate_destination_minimum_compatibility,
    _validate_local_route,
)
from ._solana_message import (
    _compile_solana_v0,
    _make_ata_instruction,
    _make_compute_unit_price_instruction,
    _make_spl_transfer_instruction,
    _make_swift_init_instruction,
    _wrap_in_cpi_proxy,
)
from ._swap_bounds import _check_minimum, _make_wallet_checks, _WalletBefore
from ._types import (
    MAYAN_REFERENCE_COMMIT,
    NONCE_RE,
    SOLANA_COMPUTE_BUDGET_PROGRAM,
    LocalRuntime,
    MayanSwiftV2LocalBuild,
    MayanSwiftV2LocalSourceSwapInstruction,
    MayanSwiftV2SourceSwapPlan,
    _LocalValidationError,
)


def _build_solana_instructions(
    quote: Mapping[str, object],
    route: _LocalCapability,
    plan: Mapping[str, object],
    swapper_address: str,
    destination_address: str,
    minimum_intermediate_amount: str,
    cancel_fee: int,
    refund_fee: int,
    submit_fee: int,
    mode: int,
    order_nonce: str,
    suggested_priority_fee: int | None,
    wallet: _WalletBefore | None,
) -> list[MayanSwiftV2LocalSourceSwapInstruction]:
    order_hash = _hash_order(
        quote,
        route,
        swapper_address,
        destination_address,
        order_nonce,
        cancel_fee,
        refund_fee,
        mode,
    )
    state_address = _find_program_address(
        (b"STATE_SOURCE", _hex_to_bytes(order_hash), _write_uint16_le(2)),
        SOLANA_SWIFT_PROGRAM,
    )[0]
    state_token_account = _associated_token_address(
        state_address, route.source_usdc_address, True
    )
    init = _make_swift_init_instruction(
        quote,
        route,
        swapper_address,
        destination_address,
        state_address,
        state_token_account,
        minimum_intermediate_amount,
        cancel_fee,
        refund_fee,
        submit_fee,
        mode,
        order_nonce,
    )
    if route.is_usdc:
        instructions: list[MayanSwiftV2LocalSourceSwapInstruction] = []
        if suggested_priority_fee is not None and suggested_priority_fee > 0:
            instructions.append(
                _make_compute_unit_price_instruction(suggested_priority_fee)
            )
        instructions.append(
            _wrap_in_cpi_proxy(
                _make_ata_instruction(
                    swapper_address,
                    state_address,
                    route.source_usdc_address,
                    True,
                )
            )
        )
        instructions.append(
            _wrap_in_cpi_proxy(
                _make_spl_transfer_instruction(
                    _associated_token_address(
                        swapper_address, route.source_usdc_address, False
                    ),
                    state_token_account,
                    swapper_address,
                    _uint64(quote["amountIn"], positive=True),
                )
            )
        )
        instructions.append(_wrap_in_cpi_proxy(init))
        return instructions
    source_swap = plan.get("sourceSwap")
    if not isinstance(source_swap, Mapping) or source_swap.get("kind") != "solana-jupiter-v6":
        _local_invalid()
    provider_instructions = cast(
        list[MayanSwiftV2LocalSourceSwapInstruction],
        source_swap["instructions"],
    )
    compute_count = sum(
        instruction["programId"] == SOLANA_COMPUTE_BUDGET_PROGRAM
        for instruction in provider_instructions
    )
    compute = provider_instructions[:compute_count]
    remainder = provider_instructions[compute_count:]
    swap_indexes = [
        index
        for index, instruction in enumerate(remainder)
        if instruction["programId"] == SOLANA_JUPITER_V6
    ]
    if not swap_indexes or swap_indexes[0] < 1:
        _local_invalid()
    swap_index = swap_indexes[0]
    setup = remainder[:swap_index]
    swap = remainder[swap_index]
    if len(remainder[swap_index + 1 :]) != 0 or wallet is None:
        _local_invalid()
    checks = _make_wallet_checks(
        route, swapper_address, wallet, _uint64(quote["amountIn"], positive=True)
    )
    return [
        *compute,
        *(_wrap_in_cpi_proxy(instruction) for instruction in setup),
        swap,
        _wrap_in_cpi_proxy(init),
        *(_wrap_in_cpi_proxy(check) for check in checks),
    ]


def _local_build_dependencies(route: _LocalCapability, with_price: bool) -> list[str]:
    """Whom a build relies on. `with_price` says that it was compared with a price."""
    from_ethereum = route.source_chain_id == ETHEREUM_CHAIN_ID
    dependencies = [
        dependency
        for dependency in route.dependencies
        if dependency != "mayan-hosted-transaction-builder"
    ]
    dependencies.append("configured-ethereum-rpc" if from_ethereum else "configured-solana-rpc")
    if with_price:
        dependencies.append("chainlink-eur-usd-price" if from_ethereum else "pyth-eurc-usd-price")
    if not from_ethereum and not route.is_usdc:
        dependencies.append("lighthouse-assertions")
    return dependencies


async def build_local_unsigned(
    request: object,
    runtime: LocalRuntime,
    options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
) -> MayanSwiftV2LocalBuild:
    try:
        value = _context_mapping(request, build=True)
        quote = _revalidate_local_quote(value.get("quote"), runtime)
        route = _validate_local_route(quote)
        parsed_quote = _parse_source_quote(quote, route)
        swapper_address = _normalize_local_address(
            value.get("swapperAddress"), route.source_chain_id
        )
        destination_address = _normalize_local_address(
            value.get("destinationAddress"), route.destination_chain_id
        )
        order_nonce = value.get("orderNonce")
        if not isinstance(order_nonce, str) or NONCE_RE.fullmatch(order_nonce) is None:
            _local_invalid()
        _validate_destination_minimum_compatibility(
            parsed_quote.root, quote["minimumAmountOut"]
        )
        _check_deadline(quote, runtime)
        own_minimum = value.get("minimumSourceUsdcAmount")
        if own_minimum is not None and _uint64(
            parsed_quote.minimum_intermediate_amount, positive=True
        ) < _uint64(own_minimum, positive=True):
            _local_invalid("minimum-too-low")
        raw_quote = quote["rawSignedQuoteJson"]
        raw_quote_sha256 = _sha256_hex(raw_quote)
        order_hash = _hash_order(
            quote,
            route,
            swapper_address,
            destination_address,
            order_nonce,
            parsed_quote.cancel_fee,
            parsed_quote.refund_fee,
            parsed_quote.mode,
        )
        binding = _quote_binding_hash(
            route,
            quote,
            raw_quote_sha256,
            order_nonce,
            swapper_address,
            destination_address,
        )
        plan = _validate_plan(
            value,
            route,
            parsed_quote,
            value.get("sourceSwapPlan"),
            raw_quote_sha256,
            order_hash,
            binding,
            swapper_address,
            destination_address,
        )
        amount_in = _uint64(quote["amountIn"], positive=True)
    except BridgeError:
        raise
    except _LocalValidationError as error:
        _fail(BridgeErrorCode.LOCAL_BUILD_INVALID, reason=error.reason)
    except Exception:
        _fail(BridgeErrorCode.LOCAL_BUILD_INVALID)

    rpc = await _fetch_source_rpc(route, plan, amount_in, own_minimum is None, runtime, options)
    try:
        if rpc.price is not None:
            _check_minimum(quote, parsed_quote.minimum_intermediate_amount, rpc.price)
        if route.source_chain_id == ETHEREUM_CHAIN_ID:
            transaction: MayanSwiftV2UnsignedTransaction = {
                "kind": "evm-unsigned-transaction",
                "chainId": ETHEREUM_CHAIN_ID,
                "from": swapper_address,
                "to": ETHEREUM_FORWARDER,
                "data": _build_evm_order_call(
                    quote,
                    route,
                    plan,
                    swapper_address,
                    destination_address,
                    parsed_quote.minimum_intermediate_amount,
                    parsed_quote.cancel_fee,
                    parsed_quote.refund_fee,
                    parsed_quote.mode,
                    order_nonce,
                ),
                "value": "0",
            }
        else:
            instructions = _build_solana_instructions(
                quote,
                route,
                plan,
                swapper_address,
                destination_address,
                parsed_quote.minimum_intermediate_amount,
                parsed_quote.cancel_fee,
                parsed_quote.refund_fee,
                parsed_quote.submit_fee,
                parsed_quote.mode,
                order_nonce,
                parsed_quote.suggested_priority_fee,
                rpc.wallet,
            )
            if rpc.recent_blockhash is None:
                _local_invalid()
            transaction = {
                "kind": "solana-v0-unsigned-transaction",
                "chainId": SOLANA_CHAIN_ID,
                "feePayer": swapper_address,
                "transactionBase64": _compile_solana_v0(
                    swapper_address,
                    rpc.recent_blockhash,
                    instructions,
                    rpc.lookup_tables,
                ),
            }
        allowance = (
            {
                "tokenDeploymentId": route.source_token_deployment_id,
                "tokenAddress": route.source_token_address,
                "owner": swapper_address,
                "spender": ETHEREUM_FORWARDER,
                "requiredAmount": quote["amountIn"],
            }
            if route.source_chain_id == ETHEREUM_CHAIN_ID
            else None
        )
        quote_copy = cast(MayanSwiftV2Quote, _clone_json(dict(quote)))
        plan_copy = cast(MayanSwiftV2SourceSwapPlan, _clone_json(dict(plan)))
        return {
            "buildKind": "mayan-swift-v2-local-unsigned",
            "providerId": "mayan-swift-v2",
            "capabilityId": route.capability_id,
            "quote": quote_copy,
            "sourceChainId": route.source_chain_id,
            "destinationChainId": route.destination_chain_id,
            "sourceSwapPlan": plan_copy,
            "transaction": transaction,
            "allowance": allowance,
            "construction": {
                "mode": "local",
                "referenceCommit": MAYAN_REFERENCE_COMMIT,
                "orderNonce": order_nonce,
                "orderHash": order_hash,
                "minimumIntermediateAmount": parsed_quote.minimum_intermediate_amount,
                "effectiveDependencies": _local_build_dependencies(route, rpc.price is not None),
                "sourceRpcEvidence": rpc.evidence,
            },
            "validation": {
                "level": "local-structural",
                "quoteSignatureLocallyVerified": False,
                "planBindingLocallyVerified": True,
                "transactionBytesLocallyConstructed": True,
                "settlementLocallyVerified": False,
            },
        }
    except BridgeError:
        raise
    except _LocalValidationError as error:
        _fail(BridgeErrorCode.LOCAL_BUILD_INVALID, reason=error.reason)
    except Exception:
        _fail(BridgeErrorCode.LOCAL_BUILD_INVALID)
