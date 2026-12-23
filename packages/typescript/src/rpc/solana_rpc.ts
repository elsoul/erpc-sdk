// The calls of erpc.solana.rpc: their parameters and results.

import type { JsonObject, JsonValue, RpcMethodSpec } from './types'

export type SolanaCommitment = 'confirmed' | 'finalized' | 'processed'
export type SolanaEncoding = 'base58' | 'base64' | 'base64+zstd' | 'jsonParsed'
export type SolanaConfig = Readonly<Record<string, unknown>>

export interface SolanaBlockRangeConfig {
  readonly commitment?: 'confirmed' | 'finalized'
  readonly minContextSlot?: number
}

export interface SolanaContext {
  readonly apiVersion?: string
  readonly slot: number
}

export interface SolanaContextResult<TValue> {
  readonly context: SolanaContext
  readonly value: TValue
}

export interface PriorityFeeEstimate {
  readonly priorityFeeEstimate: number
  readonly [key: string]: unknown
}

export interface SolanaRpcSchema {
  readonly getAccountInfo: RpcMethodSpec<
    readonly [address: string, config?: SolanaConfig],
    SolanaContextResult<JsonValue | null>
  >
  readonly getBalance: RpcMethodSpec<
    readonly [address: string, config?: SolanaConfig],
    SolanaContextResult<number>
  >
  readonly getBlock: RpcMethodSpec<
    readonly [slot: number, config?: SolanaConfig],
    JsonValue | null
  >
  readonly getBlockCommitment: RpcMethodSpec<
    readonly [slot: number],
    JsonValue
  >
  readonly getBlockHeight: RpcMethodSpec<
    readonly [config?: SolanaConfig],
    number
  >
  readonly getBlockProduction: RpcMethodSpec<
    readonly [config?: SolanaConfig],
    JsonValue
  >
  readonly getBlockTime: RpcMethodSpec<
    readonly [slot: number],
    number | null
  >
  readonly getBlocks: RpcMethodSpec<
    readonly [
      startSlot: number,
      endSlotOrConfig?: number | null | SolanaBlockRangeConfig,
      config?: SolanaBlockRangeConfig | SolanaCommitment,
    ],
    readonly number[]
  >
  readonly getBlocksWithLimit: RpcMethodSpec<
    readonly [
      startSlot: number,
      limit: number,
      config?: SolanaBlockRangeConfig | SolanaCommitment,
    ],
    readonly number[]
  >
  readonly getClusterNodes: RpcMethodSpec<readonly [], JsonValue>
  readonly getEpochInfo: RpcMethodSpec<
    readonly [config?: SolanaConfig],
    JsonValue
  >
  readonly getEpochSchedule: RpcMethodSpec<readonly [], JsonValue>
  readonly getFeeForMessage: RpcMethodSpec<
    readonly [message: string, config?: SolanaConfig],
    SolanaContextResult<number | null>
  >
  readonly getFirstAvailableBlock: RpcMethodSpec<readonly [], number>
  readonly getGenesisHash: RpcMethodSpec<readonly [], string>
  readonly getHealth: RpcMethodSpec<readonly [], string>
  readonly getHighestSnapshotSlot: RpcMethodSpec<readonly [], JsonValue>
  readonly getIdentity: RpcMethodSpec<readonly [], JsonValue>
  readonly getInflationGovernor: RpcMethodSpec<
    readonly [config?: SolanaConfig],
    JsonValue
  >
  readonly getInflationRate: RpcMethodSpec<readonly [], JsonValue>
  readonly getInflationReward: RpcMethodSpec<
    readonly [addresses: readonly string[], config?: SolanaConfig],
    JsonValue
  >
  readonly getLargestAccounts: RpcMethodSpec<
    readonly [config?: SolanaConfig],
    JsonValue
  >
  readonly getLatestBlockhash: RpcMethodSpec<
    readonly [config?: SolanaConfig],
    JsonValue
  >
  readonly getLeaderSchedule: RpcMethodSpec<
    readonly [slot?: number | null, config?: SolanaConfig],
    JsonValue | null
  >
  readonly getMaxRetransmitSlot: RpcMethodSpec<readonly [], number>
  readonly getMaxShredInsertSlot: RpcMethodSpec<readonly [], number>
  readonly getMinimumBalanceForRentExemption: RpcMethodSpec<
    readonly [dataLength: number, config?: SolanaConfig],
    number
  >
  readonly getMultipleAccounts: RpcMethodSpec<
    readonly [addresses: readonly string[], config?: SolanaConfig],
    SolanaContextResult<readonly (JsonObject | null)[]>
  >
  readonly getParsedTransaction: RpcMethodSpec<
    readonly [signature: string, config?: SolanaConfig],
    JsonValue | null
  >
  readonly getPriorityFeeEstimate: RpcMethodSpec<
    readonly [request: SolanaConfig],
    PriorityFeeEstimate
  >
  readonly getProgramAccounts: RpcMethodSpec<
    readonly [programAddress: string, config?: SolanaConfig],
    JsonValue
  >
  readonly getProgramAccountsV2: RpcMethodSpec<
    readonly [programAddress: string, config: SolanaConfig],
    JsonValue
  >
  readonly getRecentPerformanceSamples: RpcMethodSpec<
    readonly [limit?: number],
    JsonValue
  >
  readonly getRecentPrioritizationFees: RpcMethodSpec<
    readonly [addresses?: readonly string[]],
    JsonValue
  >
  readonly getSignatureStatuses: RpcMethodSpec<
    readonly [signatures: readonly string[], config?: SolanaConfig],
    JsonValue
  >
  readonly getSignaturesForAddress: RpcMethodSpec<
    readonly [address: string, config?: SolanaConfig],
    JsonValue
  >
  readonly getSlot: RpcMethodSpec<readonly [config?: SolanaConfig], number>
  readonly getSlotLeader: RpcMethodSpec<
    readonly [config?: SolanaConfig],
    string
  >
  readonly getSlotLeaders: RpcMethodSpec<
    readonly [startSlot: number, limit: number],
    readonly string[]
  >
  readonly getStakeMinimumDelegation: RpcMethodSpec<
    readonly [config?: SolanaConfig],
    SolanaContextResult<number>
  >
  readonly getSupply: RpcMethodSpec<
    readonly [config?: SolanaConfig],
    JsonValue
  >
  readonly getTokenAccountBalance: RpcMethodSpec<
    readonly [address: string, config?: SolanaConfig],
    JsonValue
  >
  readonly getTokenAccountsByDelegate: RpcMethodSpec<
    readonly [delegate: string, filter: SolanaConfig, config?: SolanaConfig],
    JsonValue
  >
  readonly getTokenAccountsByOwner: RpcMethodSpec<
    readonly [owner: string, filter: SolanaConfig, config?: SolanaConfig],
    JsonValue
  >
  readonly getTokenLargestAccounts: RpcMethodSpec<
    readonly [mint: string, config?: SolanaConfig],
    JsonValue
  >
  readonly getTokenSupply: RpcMethodSpec<
    readonly [mint: string, config?: SolanaConfig],
    JsonValue
  >
  readonly getTransaction: RpcMethodSpec<
    readonly [signature: string, config?: SolanaConfig],
    JsonValue | null
  >
  readonly getTransactionCount: RpcMethodSpec<
    readonly [config?: SolanaConfig],
    number
  >
  readonly getVersion: RpcMethodSpec<readonly [], JsonObject>
  readonly getVoteAccounts: RpcMethodSpec<
    readonly [config?: SolanaConfig],
    JsonValue
  >
  readonly isBlockhashValid: RpcMethodSpec<
    readonly [blockhash: string, config?: SolanaConfig],
    SolanaContextResult<boolean>
  >
  readonly minimumLedgerSlot: RpcMethodSpec<readonly [], number>
  readonly requestAirdrop: RpcMethodSpec<
    readonly [address: string, lamports: number, config?: SolanaConfig],
    string
  >
  readonly sendTransaction: RpcMethodSpec<
    readonly [transaction: string, config?: SolanaConfig],
    string
  >
  readonly simulateTransaction: RpcMethodSpec<
    readonly [transaction: string, config?: SolanaConfig],
    JsonValue
  >
}
