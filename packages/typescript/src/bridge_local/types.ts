import type { BridgeErrorCode } from '../bridge/errors'
import type {
  MayanSwiftV2BridgeConfig,
  MayanSwiftV2Build,
  MayanSwiftV2Quote,
  MayanSwiftV2UnsignedTransaction,
} from '../bridge/types'
import { TOKEN_CHAIN_IDS } from '../token_catalog'

export interface MayanSwiftV2LocalContext {
  readonly quote: MayanSwiftV2Quote
  readonly swapperAddress: string
  readonly destinationAddress: string
  readonly orderNonce: string
}

export interface MayanSwiftV2LocalSourceSwapInstructionAccount {
  readonly pubkey: string
  readonly isSigner: boolean
  readonly isWritable: boolean
}

export interface MayanSwiftV2LocalSourceSwapInstruction {
  readonly programId: string
  readonly accounts: readonly MayanSwiftV2LocalSourceSwapInstructionAccount[]
  readonly dataBase64: string
}

export interface MayanSwiftV2LocalSourceSwapNone {
  readonly kind: 'none'
}

export interface MayanSwiftV2LocalSourceSwapEvmRouter {
  readonly kind: 'evm-router'
  readonly routerAddress: string
  readonly calldata: string
  readonly rawResponseSha256: string
  readonly rawProviderSourceSwapJson: string
}

export interface MayanSwiftV2LocalSourceSwapSolanaJupiter {
  readonly kind: 'solana-jupiter-v6'
  readonly instructions: readonly MayanSwiftV2LocalSourceSwapInstruction[]
  readonly addressLookupTableAddresses: readonly string[]
  readonly rawResponseSha256: string
  readonly rawProviderSourceSwapJson: string
}

export type MayanSwiftV2LocalSourceSwapPlan =
  | MayanSwiftV2LocalSourceSwapNone
  | MayanSwiftV2LocalSourceSwapEvmRouter
  | MayanSwiftV2LocalSourceSwapSolanaJupiter

export interface MayanSwiftV2SourceSwapPlan {
  readonly planKind: 'mayan-swift-v2-local-source-swap'
  readonly providerId: 'mayan-swift-v2'
  readonly capabilityId: string
  readonly sourceChainId: string
  readonly destinationChainId: string
  readonly sourceTokenDeploymentId: string
  readonly destinationTokenDeploymentId: string
  readonly quoteId: string
  readonly rawQuoteSha256: string
  readonly orderNonce: string
  readonly swapperAddress: string
  readonly destinationAddress: string
  readonly orderHash: string
  readonly quoteBindingHash: string
  readonly minimumIntermediateAmount: string
  readonly sourceSwap: MayanSwiftV2LocalSourceSwapPlan
  readonly planHash: string
}

export interface MayanSwiftV2LocalBuildRequest extends MayanSwiftV2LocalContext {
  readonly sourceSwapPlan: MayanSwiftV2SourceSwapPlan
}

export interface MayanSwiftV2LocalEvmRpcEvidence {
  readonly kind: 'evm'
  readonly rpcChainId: '0x1'
  readonly code: readonly { readonly address: string; readonly keccak256: string }[]
}

export interface MayanSwiftV2LocalSolanaRpcLookupTableEvidence {
  readonly address: string
  readonly dataSha256: string
}

export interface MayanSwiftV2LocalSolanaRpcEvidence {
  readonly kind: 'solana'
  readonly genesisHash: string
  readonly blockhashContextSlot: string
  readonly accountContextSlot: string
  readonly recentBlockhash: string
  readonly lastValidBlockHeight: string
  readonly lookupTables: readonly MayanSwiftV2LocalSolanaRpcLookupTableEvidence[]
}

export type MayanSwiftV2LocalSourceRpcEvidence =
  | MayanSwiftV2LocalEvmRpcEvidence
  | MayanSwiftV2LocalSolanaRpcEvidence

export interface MayanSwiftV2LocalConstruction {
  readonly mode: 'local'
  readonly referenceCommit: 'c4c98031aaad9264d17630d7b4de0cb18688cf78'
  readonly orderNonce: string
  readonly orderHash: string
  readonly minimumIntermediateAmount: string
  readonly effectiveDependencies: readonly string[]
  readonly sourceRpcEvidence: MayanSwiftV2LocalSourceRpcEvidence
}

export interface MayanSwiftV2LocalBuildValidation {
  readonly level: 'local-structural'
  readonly quoteSignatureLocallyVerified: false
  readonly planBindingLocallyVerified: true
  readonly transactionBytesLocallyConstructed: true
  readonly settlementLocallyVerified: false
}

export interface MayanSwiftV2LocalBuild {
  readonly buildKind: 'mayan-swift-v2-local-unsigned'
  readonly providerId: 'mayan-swift-v2'
  readonly capabilityId: string
  readonly quote: MayanSwiftV2Quote
  readonly sourceChainId: string
  readonly destinationChainId: string
  readonly sourceSwapPlan: MayanSwiftV2SourceSwapPlan
  readonly transaction: MayanSwiftV2UnsignedTransaction
  readonly allowance: MayanSwiftV2Build['allowance']
  readonly construction: MayanSwiftV2LocalConstruction
  readonly validation: MayanSwiftV2LocalBuildValidation
}

export interface MayanSwiftV2LocalRuntimeConfig {
  readonly localBuild: MayanSwiftV2BridgeConfig['localBuild']
  readonly fetch: typeof globalThis.fetch
  readonly timeoutMs: number
  readonly minimumQuoteValiditySeconds: number
  readonly validateQuote: (
    quote: MayanSwiftV2Quote,
    invalidCode: BridgeErrorCode,
  ) => MayanSwiftV2Quote
  readonly fail: (code: BridgeErrorCode) => never
}

export interface LocalCapability {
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

export const ETHEREUM_CHAIN_ID = TOKEN_CHAIN_IDS.ethereumMainnet
export const SOLANA_CHAIN_ID = TOKEN_CHAIN_IDS.solanaMainnet
export const ETHEREUM_FORWARDER = '0x337685fdab40d39bd02028545a4ffa7d287cc3e2'
export const ETHEREUM_FORWARDER_PROVIDER = '0x337685fdaB40D39bd02028545a4FfA7D287cC3E2'
export const SOLANA_SWIFT_PROGRAM = 'mayan34VedncxdK2XobtvWFDXQASUTBXhUVzt2kKgny'
export const SOLANA_JUPITER_V6 = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
export const SOLANA_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const SOLANA_ASSOCIATED_TOKEN_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
export const SOLANA_SYSTEM_PROGRAM = '11111111111111111111111111111111'
export const SOLANA_SYSVAR_RENT = 'SysvarRent111111111111111111111111111111111'
export const SOLANA_COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111'
export const SOLANA_CPI_PROXY_PROGRAM = 'D8C8iW6zmoKg5TRr8nQ7h14TMWqQX8FiBdj2ju5MF3wa'
export const SOLANA_ANCHOR_EVENT_AUTHORITY = 'D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf'
export const SOLANA_FEE_MANAGER_PROGRAM = '5VtQHnhs2pfVEr68qQsbTRwKh4JV5GTu9mBHgHFxpHeQ'
export const SOLANA_MAINNET_GENESIS_HASH = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
export const SOLANA_MAYAN_LOOKUP_TABLE = 'Ff3yi1meWQQ19VPZMzGg6H8JQQeRudiV7QtVtyzJyoht'
export const SOLANA_ADDRESS_LOOKUP_TABLE_OWNER = 'AddressLookupTab1e1111111111111111111111111'
export const SOLANA_ROUTE_V2_DISCRIMINATOR = 'bb64facc31c4af14'
export const SOLANA_ROUTE_V2_WHIRLPOOL_TAIL = '000001000000110010270001'
export const SOLANA_ROUTE_V2_RAYDIUM_TAIL = '0000010000001a10270001'
export const SOLANA_WHIRLPOOL_PROGRAM = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc'
export const SOLANA_WHIRLPOOL_POOL = 'ArisQNcbjXPJD7RgPRvysatX3xcfHPTbcTkfD8kDoZ9i'
export const SOLANA_RAYDIUM_CLMM_PROGRAM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK'
export const SOLANA_RAYDIUM_CLMM_POOL = '2zVV22uNWdJNmkXpj5vCrMzwHGBoJdsyV7qACh29sK1w'
export const SOLANA_INIT_ORDER_DISCRIMINATOR = '204c290c27a284db'
export const EVM_SOURCE_SWAP_SELECTOR = '0x3f0bde25'
export const SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT = 'https://price-api.mayan.finance/v3'
export const MAYAN_REFERENCE_COMMIT = 'c4c98031aaad9264d17630d7b4de0cb18688cf78'
export const MAYAN_ORACLE_SDK_VERSION = '15_2_2'
export const MAX_RESPONSE_BYTES = 1024 * 1024
export const MAX_JSON_DEPTH = 32
export const MAX_ROUTER_CALLDATA_BYTES = 16_384
export const MAX_SOLANA_SWAP_ACCOUNTS = 64
export const MAX_SOLANA_SWAP_DATA_BYTES = 4096
export const MAX_LOOKUP_TABLES = 8
export const MAX_LOOKUP_TABLE_ADDRESSES = 256
export const MAX_SOLANA_TRANSACTION_BYTES = 1232
export const UINT64_MAX = (1n << 64n) - 1n
export const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/u
export const HEX_BYTES = /^0x(?:[0-9a-fA-F]{2})*$/u
export const UINT64 = /^(0|[1-9][0-9]*)$/u
export const NONCE = /^0x[0-9a-f]{32}$/u
export const PLAIN_DECIMAL = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u
export const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
