import type { RpcEndpointConfig } from '../config'
import type { TOKEN_CHAIN_IDS } from '../token_catalog'

export interface MayanSwiftV2BridgeConfig {
  readonly builderEndpoint?: string
  readonly explorerEndpoint?: string
  readonly builderApiKey?: string
  readonly allowUnauthenticatedBuild?: boolean
  readonly minimumQuoteValiditySeconds?: number
  readonly timeoutMs?: number
  readonly fetch?: typeof globalThis.fetch
  readonly localBuild?: MayanSwiftV2LocalBuildConfig
}

export interface MayanSwiftV2LocalBuildConfig {
  readonly sourceSwapEndpoint?: string
  readonly ethereumRpc?: RpcEndpointConfig
  readonly solanaRpc?: RpcEndpointConfig
}

export interface BridgeRequestOptions {
  readonly signal?: AbortSignal
}

export interface MayanSwiftV2QuoteRequest {
  readonly sourceChainId: string
  readonly destinationChainId: string
  readonly sourceTokenDeploymentId: string
  readonly destinationTokenDeploymentId: string
  readonly amountIn: string
  readonly slippageBps: number
}

export interface MayanSwiftV2SourceSwap {
  readonly required: boolean
  readonly inputTokenDeploymentId: string
  readonly intermediateTokenDeploymentId: string
  readonly intermediateTokenAddress: string
  readonly intermediateTokenStandard: string
  readonly intermediateTokenDecimals: 6
  readonly providerMinimumAmount: string
  readonly routerKind: 'provider-selected-evm' | 'jupiter-v6' | null
  readonly routerAddress: string | null
}

export interface MayanSwiftV2Quote {
  readonly quoteKind: 'mayan-swift-v2'
  readonly providerId: 'mayan-swift-v2'
  readonly sourceChainId: string
  readonly destinationChainId: string
  readonly sourceTokenDeploymentId: string
  readonly destinationTokenDeploymentId: string
  readonly amountIn: string
  readonly expectedAmountOut: string
  readonly minimumAmountOut: string
  readonly minimumReceived: string
  readonly deadline: string
  readonly slippageBps: number
  readonly quoteId: string
  readonly providerSignature: string
  readonly sourceSwap: MayanSwiftV2SourceSwap
  readonly dependencies: readonly string[]
  readonly quoteVerification: 'provider-signed-not-locally-verified'
  readonly rawSignedQuoteJson: string
}

export type MayanSwiftV2QuoteResult = readonly MayanSwiftV2Quote[]

export interface MayanEvmUnsignedTransaction {
  readonly kind: 'evm-unsigned-transaction'
  readonly chainId: 'eip155:1'
  readonly from: string
  readonly to: string
  readonly data: string
  readonly value: '0'
}

export interface MayanSolanaUnsignedTransaction {
  readonly kind: 'solana-v0-unsigned-transaction'
  readonly chainId: typeof TOKEN_CHAIN_IDS.solanaMainnet
  readonly feePayer: string
  readonly transactionBase64: string
}

export type MayanSwiftV2UnsignedTransaction =
  | MayanEvmUnsignedTransaction
  | MayanSolanaUnsignedTransaction

export interface MayanSwiftV2BuildValidation {
  readonly level: 'structural'
  readonly quoteSignatureLocallyVerified: false
  readonly transactionSemanticsLocallyVerified: false
  readonly settlementLocallyVerified: false
}

export interface MayanSwiftV2Build {
  readonly buildKind: 'mayan-swift-v2-unsigned'
  readonly providerId: 'mayan-swift-v2'
  readonly quote: MayanSwiftV2Quote
  readonly sourceChainId: string
  readonly destinationChainId: string
  readonly transaction: MayanSwiftV2UnsignedTransaction
  readonly allowance: {
    readonly tokenDeploymentId: string
    readonly tokenAddress: string
    readonly owner: string
    readonly spender: string
    readonly requiredAmount: string
  } | null
  readonly validation: MayanSwiftV2BuildValidation
  readonly rawProviderBuildJson: string
}

export type MayanSwiftV2BuildResult = MayanSwiftV2Build

export interface MayanSwiftV2StatusRequest {
  readonly sourceChainId: string
  readonly sourceTransactionHash: string
}

export interface MayanSwiftV2Status {
  readonly statusKind: 'mayan-explorer-index'
  readonly providerId: 'mayan-swift-v2'
  readonly sourceChainId: string
  readonly sourceTransactionHash: string
  readonly state: 'in-progress' | 'completed' | 'refunded' | 'unknown'
  readonly providerClientStatus: string
  readonly providerStatus: string | null
  readonly statusVerification: 'provider-indexed-not-locally-verified'
  readonly rawProviderStatusJson: string
}

export type MayanSwiftV2StatusResult = MayanSwiftV2Status

export interface MayanSwiftV2BuildRequest {
  readonly quote: MayanSwiftV2Quote
  readonly swapperAddress: string
  readonly destinationAddress: string
  readonly refundAddress?: string
}

export type MayanSwiftV2BuildUnsignedRequest = MayanSwiftV2BuildRequest

export type JsonRecord = Record<string, unknown>

export interface JsonNode {
  readonly value: unknown
  readonly start: number
  readonly end: number
  readonly objectEntries?: ReadonlyMap<string, JsonNode>
  readonly arrayItems?: readonly JsonNode[]
  readonly rawNumber?: string
}

export interface ProviderResponse {
  readonly text: string
  readonly root: JsonNode
}

export interface NormalizedBridgeConfig {
  readonly builderEndpoint: URL
  readonly explorerEndpoint: URL
  readonly builderApiKey?: string
  readonly allowUnauthenticatedBuild: boolean
  readonly minimumQuoteValiditySeconds: number
  readonly timeoutMs: number
  readonly fetch: typeof globalThis.fetch
  readonly localBuild?: MayanSwiftV2LocalBuildConfig
}

export interface BridgeCapability {
  readonly bridgeCapabilityId: string
  readonly providerId: string
  readonly capabilityKind: string
  readonly sourceChainId: string
  readonly destinationChainId: string
  readonly sourceTokenDeploymentId: string
  readonly destinationTokenDeploymentId: string
  readonly sourceTokenAddress: string
  readonly destinationTokenAddress: string
  readonly sourceTokenStandard: string
  readonly destinationTokenStandard: string
  readonly sourceTokenDecimals: number
  readonly destinationTokenDecimals: number
  readonly sourceProviderChainName: string
  readonly destinationProviderChainName: string
  readonly sourceProviderChainId: number
  readonly destinationProviderChainId: number
  readonly sourceWormholeChainId: number
  readonly destinationWormholeChainId: number
  readonly sourceUsdcDeploymentId: string
  readonly sourceUsdcAddress: string
  readonly sourceUsdcStandard: string
  readonly sourceUsdcDecimals: number
  readonly swiftContract: string
  readonly forwarderAddress: string | null
  readonly forwarderFunctionSelector: string | null
  readonly jupiterProgramAddress: string | null
  readonly builderEndpoint: string
  readonly explorerEndpoint: string
  readonly dependencies: readonly string[]
  readonly status: string
}
