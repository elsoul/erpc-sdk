// The public types of the local build, and its constants: addresses, byte
// patterns, and limits.
import type { BridgeErrorCode } from '../bridge/errors'
import { SOLANA_JUPITER_V6 } from '../bridge/request'
import type {
  MayanSwiftV2BridgeConfig,
  MayanSwiftV2Build,
  MayanSwiftV2Quote,
  MayanSwiftV2UnsignedTransaction,
} from '../bridge/types'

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
  /**
   * The least USDC, in its smallest units, that the swap of your EURC may give. Without it the
   * SDK compares the quote with a price that it reads from the source chain.
   */
  readonly minimumSourceUsdcAmount?: string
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

export const ETHEREUM_FORWARDER_PROVIDER = '0x337685fdaB40D39bd02028545a4FfA7D287cC3E2'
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
/**
 * The programs that a route may name. A program can call only the programs that its instruction
 * names, so no exchange of a route can use the wallet's signature anywhere else.
 */
export const SOLANA_ROUTE_PROGRAMS: readonly string[] = [
  SOLANA_TOKEN_PROGRAM,
  SOLANA_JUPITER_V6,
  'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc', // Orca Whirlpool
  'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK', // Raydium CLMM
]
/** Compares accounts with given values, and writes nothing. Nobody can change this program. */
export const SOLANA_LIGHTHOUSE_PROGRAM = 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'
/** How much of each account of a route is read. A token account has 165 bytes. */
export const SOLANA_ACCOUNT_READ_BYTES = 1_024
/** What an order may take of the wallet's SOL, for the rent of its accounts and the fees. */
export const SOLANA_LAMPORT_BUDGET = 10_000_000n
/** Chainlink EUR / USD on Ethereum. A new value comes at least once a day. */
export const ETHEREUM_EURO_PRICE_FEED = '0xb49f677943bc038e9857d61e7d053caa2c1734c1'
export const ETHEREUM_PRICE_MAX_AGE_SECONDS = 90_000
/** Pyth EURC / USD on Solana. A new value comes about every minute. */
export const SOLANA_EURC_PRICE_ACCOUNT = 'HyBsZY1UiGttbQ3ppBmnFVss9rmDAEvEbtYxdfjNAqBZ'
export const SOLANA_EURC_PRICE_FEED = '76fa85158bf14ede77087fe3ae472f66213f6ea2f5b411cb2de472794990fa5c'
export const SOLANA_PYTH_RECEIVER_PROGRAM = 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ'
export const SOLANA_PRICE_MAX_AGE_SECONDS = 3_600
/** How far below the price the least USDC may be, beside the slippage that the caller chose. */
export const PRICE_ALLOWANCE_BPS = 100n
/** How long an order may lock the tokens. The provider's own orders last less than an hour. */
export const MAX_ORDER_SECONDS = 86_400
/** What a refund may cost beside the share that the caller already agreed to lose: 10 USDC. */
export const REFUND_FEE_ALLOWANCE = 10_000_000n
export const SOLANA_INIT_ORDER_DISCRIMINATOR = '204c290c27a284db'
export const SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT = 'https://price-api.mayan.finance/v3'
export const MAYAN_REFERENCE_COMMIT = 'c4c98031aaad9264d17630d7b4de0cb18688cf78'
export const MAYAN_ORACLE_SDK_VERSION = '15_2_2'
export const MAX_ROUTER_CALLDATA_BYTES = 16_384
export const MAX_SOLANA_SWAP_ACCOUNTS = 64
export const MAX_SOLANA_SWAP_DATA_BYTES = 4096
export const MAX_LOOKUP_TABLES = 8
export const MAX_LOOKUP_TABLE_ADDRESSES = 256
export const MAX_SOLANA_TRANSACTION_BYTES = 1232
export const NONCE = /^0x[0-9a-f]{32}$/u
export const PLAIN_DECIMAL = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u
