import type { DexDeployment, PoolDefinition } from '../dex_catalog'
import type { RpcSendOptions } from '../rpc/types'
import type { TokenDeployment } from '../token_catalog'
import type { HttpJsonRpcTransport } from '../transport/http'

export interface SwapFreshness {
  readonly maxBlockAgeSeconds?: number
  readonly maxBlockLag?: number
  readonly maxClockSkewSeconds?: number
}

export interface ExactInputQuoteRequest {
  readonly chainId: string
  readonly poolDefinitionId: string
  readonly inputTokenDeploymentId: string
  readonly outputTokenDeploymentId: string
  readonly amountIn: string
  readonly freshness?: SwapFreshness
}

export interface ExactInputQuoteResult {
  readonly quoteKind: 'exact-input'
  readonly chainId: string
  readonly poolDefinitionId: string
  readonly dexDeploymentId: string
  readonly adapterKind: string
  readonly inputTokenDeploymentId: string
  readonly outputTokenDeploymentId: string
  readonly amountIn: string
  readonly amountOut: string
  readonly fee: {
    readonly numerator: string
    readonly denominator: string
  }
  readonly snapshot: {
    readonly kind: 'evm-block'
    readonly blockNumber: string
    readonly blockHash: string
    readonly blockTimestamp: string
  }
  readonly tokenCatalogDigest: string
  readonly dexCatalogDigest: string
}

export interface PrepareExactInputSwapRequest extends ExactInputQuoteRequest {
  readonly sender: string
  readonly recipient: string
  readonly slippageBps: number
  readonly deadline: string
}

/** Alias for callers that prefer a shorter execution request name. */
export type ExactInputSwapRequest = PrepareExactInputSwapRequest

export interface ExactInputSwapPathEntry {
  readonly tokenDeploymentId: string
  readonly address: string
  readonly standard: 'erc20'
  readonly representationKind: TokenDeployment['representationKind']
}

export interface ExactInputSwapPreparation {
  readonly preparationKind: 'evm-router-v2-exact-input'
  readonly executionCapabilityId: string
  readonly executionCapabilityDigest: string
  readonly quote: ExactInputQuoteResult
  readonly minimumAmountOut: string
  readonly slippageBps: number
  readonly deadline: string
  readonly recipient: string
  readonly path: readonly [ExactInputSwapPathEntry, ExactInputSwapPathEntry]
  readonly transaction: {
    readonly kind: 'evm-unsigned-transaction'
    readonly chainId: string
    readonly from: string
    readonly to: string
    readonly data: string
    readonly value: '0'
  }
  readonly allowance: {
    readonly tokenDeploymentId: string
    readonly tokenAddress: string
    readonly owner: string
    readonly spender: string
    readonly requiredAmount: string
  }
}

export interface ExactInputSwapSimulation {
  readonly simulationKind: 'evm-call'
  readonly preparation: ExactInputSwapPreparation
  readonly snapshot: ExactInputQuoteResult['snapshot']
  readonly currentAllowance: string
  readonly amounts: readonly [string, string]
  readonly amountOut: string
}

/** Alias for callers that prefer the method-name result spelling. */
export type PrepareExactInputSwapResult = ExactInputSwapPreparation

/** Alias for callers that use the generic preparation name. */
export type SwapPreparation = ExactInputSwapPreparation

/** Alias for callers that prefer the method-name result spelling. */
export type SimulateExactInputSwapResult = ExactInputSwapSimulation

/** Alias for callers that use the generic simulation name. */
export type SwapSimulation = ExactInputSwapSimulation

export interface SwapClient {
  readonly quoteExactInput: (
    request: ExactInputQuoteRequest,
    options?: RpcSendOptions,
  ) => Promise<ExactInputQuoteResult>
  readonly prepareExactInputSwap: (
    request: PrepareExactInputSwapRequest,
    options?: RpcSendOptions,
  ) => Promise<ExactInputSwapPreparation>
  readonly simulateExactInputSwap: (
    request: PrepareExactInputSwapRequest,
    options?: RpcSendOptions,
  ) => Promise<ExactInputSwapSimulation>
}

export interface SwapClientOptions {
  readonly ethereum: HttpJsonRpcTransport
  readonly avalanche: HttpJsonRpcTransport
  /** Test-only clock injection. Deliberately not exposed by createErpcClient. */
  readonly clock?: () => number
}

export interface NormalizedFreshness {
  readonly maxBlockAgeSeconds: number
  readonly maxBlockLag: number
  readonly maxClockSkewSeconds: number
}

export interface NormalizedRequest {
  readonly request: {
    readonly chainId: string
    readonly poolDefinitionId: string
    readonly inputTokenDeploymentId: string
    readonly outputTokenDeploymentId: string
    readonly amountIn: string
    readonly freshness: NormalizedFreshness
  }
  readonly amountIn: bigint
  readonly pool: PoolDefinition
  readonly dex: DexDeployment
  readonly input: TokenDeployment
  readonly output: TokenDeployment
  readonly freshness: NormalizedFreshness
}

export interface Header {
  readonly number: bigint
  readonly hash: string
  readonly timestamp: bigint
}

export interface Reserves {
  readonly reserve0: bigint
  readonly reserve1: bigint
}

export interface EvmState {
  readonly initial: Header
  readonly latestAfterReads: Header
  readonly reserves: Reserves
}

export interface SwapExecutionCapability {
  readonly swapExecutionCapabilityId: string
  readonly chainId: string
  readonly dexDeploymentId: string
  readonly poolDefinitionId: string
  readonly factoryAddress: string
  readonly routerAddress: string
  readonly routerKind: string
  readonly adapterKind: string
  readonly token0DeploymentId: string
  readonly token0Address: string
  readonly token0Standard: 'erc20'
  readonly token1DeploymentId: string
  readonly token1Address: string
  readonly token1Standard: 'erc20'
  readonly wrappedNativeTokenDeploymentId: string
  readonly wrappedNativeTokenAddress: string
  readonly wrappedNativeFunctionSelector: string
  readonly functionKind: string
  readonly functionSignature: string
  readonly functionSelector: string
  readonly status: 'active'
}

export interface ExecutionRequestSnapshot {
  readonly quoteRequest: ExactInputQuoteRequest
  readonly sender: unknown
  readonly recipient: unknown
  readonly slippageBps: unknown
  readonly deadline: unknown
}

export interface NormalizedExecutionRequest {
  readonly normalized: NormalizedRequest
  readonly sender: string
  readonly recipient: string
  readonly slippageBps: number
  readonly deadline: string
  readonly deadlineValue: bigint
}

export interface PreparedExecutionContext {
  readonly normalized: NormalizedExecutionRequest
  readonly capability: SwapExecutionCapability
  readonly transport: HttpJsonRpcTransport
  readonly state: EvmState
  readonly quote: ExactInputQuoteResult
  readonly preparation: ExactInputSwapPreparation
}
