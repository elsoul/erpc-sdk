"""The public shapes of quotes, unsigned builds, and statuses."""

from __future__ import annotations

from typing import NotRequired, TypeAlias, TypedDict


class BridgeRequestOptions(TypedDict, total=False):
    """Reserved request-options shape for callers that use mapping options."""

    cancel_event: object


class MayanSwiftV2QuoteRequest(TypedDict):
    sourceChainId: str
    destinationChainId: str
    sourceTokenDeploymentId: str
    destinationTokenDeploymentId: str
    amountIn: str
    slippageBps: int


class MayanSwiftV2SourceSwap(TypedDict):
    required: bool
    inputTokenDeploymentId: str
    intermediateTokenDeploymentId: str
    intermediateTokenAddress: str
    intermediateTokenStandard: str
    intermediateTokenDecimals: int
    providerMinimumAmount: str
    routerKind: str | None
    routerAddress: str | None


class MayanSwiftV2Quote(TypedDict):
    quoteKind: str
    providerId: str
    sourceChainId: str
    destinationChainId: str
    sourceTokenDeploymentId: str
    destinationTokenDeploymentId: str
    amountIn: str
    expectedAmountOut: str
    minimumAmountOut: str
    minimumReceived: str
    deadline: str
    slippageBps: int
    quoteId: str
    providerSignature: str
    sourceSwap: MayanSwiftV2SourceSwap
    dependencies: list[str]
    quoteVerification: str
    rawSignedQuoteJson: str


MayanEvmUnsignedTransaction = TypedDict(
    "MayanEvmUnsignedTransaction",
    {
        "kind": str,
        "chainId": str,
        "from": str,
        "to": str,
        "data": str,
        "value": str,
    },
)


class MayanSolanaUnsignedTransaction(TypedDict):
    kind: str
    chainId: str
    feePayer: str
    transactionBase64: str


MayanSwiftV2UnsignedTransaction: TypeAlias = (
    MayanEvmUnsignedTransaction | MayanSolanaUnsignedTransaction
)


class MayanSwiftV2BuildValidation(TypedDict):
    level: str
    quoteSignatureLocallyVerified: bool
    transactionSemanticsLocallyVerified: bool
    settlementLocallyVerified: bool


class MayanSwiftV2Allowance(TypedDict):
    tokenDeploymentId: str
    tokenAddress: str
    owner: str
    spender: str
    requiredAmount: str


class MayanSwiftV2Build(TypedDict):
    buildKind: str
    providerId: str
    quote: MayanSwiftV2Quote
    sourceChainId: str
    destinationChainId: str
    transaction: dict[str, object]
    allowance: MayanSwiftV2Allowance | None
    validation: MayanSwiftV2BuildValidation
    rawProviderBuildJson: str


class MayanSwiftV2BuildRequest(TypedDict):
    quote: MayanSwiftV2Quote
    swapperAddress: str
    destinationAddress: str
    refundAddress: NotRequired[str]


MayanSwiftV2BuildUnsignedRequest = MayanSwiftV2BuildRequest


class MayanSwiftV2StatusRequest(TypedDict):
    sourceChainId: str
    sourceTransactionHash: str


class MayanSwiftV2Status(TypedDict):
    statusKind: str
    providerId: str
    sourceChainId: str
    sourceTransactionHash: str
    state: str
    providerClientStatus: str
    providerStatus: str | None
    statusVerification: str
    rawProviderStatusJson: str


MayanSwiftV2QuoteResult = list[MayanSwiftV2Quote]
MayanSwiftV2BuildResult = MayanSwiftV2Build
MayanSwiftV2StatusResult = MayanSwiftV2Status
