"""The shapes of requests, quotes, and preparations, public and internal."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, NotRequired, TypedDict

from .._token_catalog_data import TokenDeployment
from ..dex_catalog import DexDeployment, PoolDefinition
from ..transport import HttpJsonRpcTransport


class SwapFreshness(TypedDict, total=False):
    """Optional freshness limits for an exact-input quote."""

    maxBlockAgeSeconds: int
    maxBlockLag: int
    maxClockSkewSeconds: int


class ExactInputQuoteRequest(TypedDict):
    """The six-field public quote request."""

    chainId: str
    poolDefinitionId: str
    inputTokenDeploymentId: str
    outputTokenDeploymentId: str
    amountIn: str
    freshness: NotRequired[SwapFreshness]


class QuoteFee(TypedDict):
    numerator: str
    denominator: str


class EvmBlockSnapshot(TypedDict):
    kind: Literal["evm-block"]
    blockNumber: str
    blockHash: str
    blockTimestamp: str


class ExactInputQuoteResult(TypedDict):
    """Result returned by :meth:`SwapClient.quote_exact_input`."""

    quoteKind: Literal["exact-input"]
    chainId: str
    poolDefinitionId: str
    dexDeploymentId: str
    adapterKind: str
    inputTokenDeploymentId: str
    outputTokenDeploymentId: str
    amountIn: str
    amountOut: str
    fee: QuoteFee
    snapshot: EvmBlockSnapshot
    tokenCatalogDigest: str
    dexCatalogDigest: str


class PrepareExactInputSwapRequest(ExactInputQuoteRequest):
    """Flat exact-input request with the local execution fields."""

    sender: str
    recipient: str
    slippageBps: int
    deadline: str


# Alias for callers that prefer a shorter execution request name.
ExactInputSwapRequest = PrepareExactInputSwapRequest


class ExactInputSwapPathEntry(TypedDict):
    tokenDeploymentId: str
    address: str
    standard: Literal["erc20"]
    representationKind: str


ExactInputSwapTransaction = TypedDict(
    "ExactInputSwapTransaction",
    {
        "kind": Literal["evm-unsigned-transaction"],
        "chainId": str,
        "from": str,
        "to": str,
        "data": str,
        "value": Literal["0"],
    },
)


class ExactInputSwapAllowance(TypedDict):
    tokenDeploymentId: str
    tokenAddress: str
    owner: str
    spender: str
    requiredAmount: str


class ExactInputSwapPreparation(TypedDict):
    """Unsigned, chain-bound EVM transaction preparation."""

    preparationKind: Literal["evm-router-v2-exact-input"]
    executionCapabilityId: str
    executionCapabilityDigest: str
    quote: ExactInputQuoteResult
    minimumAmountOut: str
    slippageBps: int
    deadline: str
    recipient: str
    path: list[ExactInputSwapPathEntry]
    transaction: ExactInputSwapTransaction
    allowance: ExactInputSwapAllowance


class ExactInputSwapSimulation(TypedDict):
    """Read-only router simulation result."""

    simulationKind: Literal["evm-call"]
    preparation: ExactInputSwapPreparation
    snapshot: EvmBlockSnapshot
    currentAllowance: str
    amounts: list[str]
    amountOut: str


# Aliases matching the method-name result spellings used by other packages.
PrepareExactInputSwapResult = ExactInputSwapPreparation
SimulateExactInputSwapResult = ExactInputSwapSimulation
SwapPreparation = ExactInputSwapPreparation
SwapSimulation = ExactInputSwapSimulation


@dataclass(frozen=True, slots=True)
class _Freshness:
    max_block_age_seconds: int
    max_block_lag: int
    max_clock_skew_seconds: int


@dataclass(frozen=True, slots=True)
class _NormalizedRequest:
    chain_id: str
    pool_definition_id: str
    input_token_deployment_id: str
    output_token_deployment_id: str
    amount_in_text: str
    amount_in: int
    freshness: _Freshness
    pool: PoolDefinition
    dex: DexDeployment
    input_token: TokenDeployment
    output_token: TokenDeployment


@dataclass(frozen=True, slots=True)
class _Header:
    number: int
    block_hash: str
    timestamp: int


@dataclass(frozen=True, slots=True)
class _Reserves:
    reserve0: int
    reserve1: int


@dataclass(frozen=True, slots=True)
class _EvmState:
    initial: _Header
    latest_after_reads: _Header
    reserves: _Reserves


@dataclass(frozen=True, slots=True)
class _ExecutionRequestSnapshot:
    quote_request: Mapping[str, object]
    sender: object
    recipient: object
    slippage_bps: object
    deadline: object


@dataclass(frozen=True, slots=True)
class _NormalizedExecutionRequest:
    normalized: _NormalizedRequest
    sender: str
    recipient: str
    slippage_bps: int
    deadline: str
    deadline_value: int


@dataclass(frozen=True, slots=True)
class _PreparedExecutionContext:
    normalized: _NormalizedExecutionRequest
    capability: Mapping[str, object]
    transport: HttpJsonRpcTransport
    state: _EvmState
    quote: ExactInputQuoteResult
    preparation: ExactInputSwapPreparation
