import { ErpcBatchPolicyError } from '../errors'
import type { HttpJsonRpcTransport } from '../transport/http'
import { createRpcNamespace, type RpcNamespace } from './client'
import type { SolanaAnalyticsSchema } from './solana_analytics'
import type { SolanaDasSchema } from './solana_das'
import type { SolanaHistorySchema } from './solana_history'
import type { SolanaLeaderSchema } from './solana_leaders'
import type { SolanaRpcResults } from './solana_results'
import type { SolanaRpcSchema } from './solana_rpc'
import type { RpcBatchCall, WithResults } from './types'

export type {
  PriorityFeeEstimate,
  SolanaBlockRangeConfig,
  SolanaCommitment,
  SolanaConfig,
  SolanaContext,
  SolanaContextResult,
  SolanaEncoding,
  SolanaRpcSchema,
} from './solana_rpc'
export type {
  AssetBatchRequest,
  AssetListRequest,
  AssetRequest,
  IndexedAsset,
  IndexedAssetList,
  IndexedAssetProof,
  SolanaDasSchema,
} from './solana_das'
export type {
  AddressTransaction,
  AddressTransactionPage,
  AddressTransactionsOptions,
  AddressTransfer,
  AddressTransferPage,
  AddressTransfersOptions,
  NumericFilter,
  SolanaHistorySchema,
} from './solana_history'
export type {
  LeaderSlot,
  LeaderSlotsResult,
  PingMeasurement,
  SolanaLeaderSchema,
  ValidatorInformation,
  ValidatorsInformationOptions,
  ValidatorsInformationResult,
} from './solana_leaders'
export type {
  AnalyticsTimeBound,
  EpochSummary,
  ProgramStatsBucket,
  ProgramStatsOptions,
  SlotStatsOptions,
  SlotStatsRow,
  SolanaAnalyticsSchema,
  TopProgramRow,
  TopProgramsOptions,
  TpsBucket,
  TpsTimeseriesOptions,
} from './solana_analytics'

export const SOLANA_RPC_METHODS = [
  'getAccountInfo',
  'getBalance',
  'getBlock',
  'getBlockCommitment',
  'getBlockHeight',
  'getBlockProduction',
  'getBlockTime',
  'getBlocks',
  'getBlocksWithLimit',
  'getClusterNodes',
  'getEpochInfo',
  'getEpochSchedule',
  'getFeeForMessage',
  'getFirstAvailableBlock',
  'getGenesisHash',
  'getHealth',
  'getHighestSnapshotSlot',
  'getIdentity',
  'getInflationGovernor',
  'getInflationRate',
  'getInflationReward',
  'getLargestAccounts',
  'getLatestBlockhash',
  'getLeaderSchedule',
  'getMaxRetransmitSlot',
  'getMaxShredInsertSlot',
  'getMinimumBalanceForRentExemption',
  'getMultipleAccounts',
  'getParsedTransaction',
  'getPriorityFeeEstimate',
  'getProgramAccounts',
  'getProgramAccountsV2',
  'getRecentPerformanceSamples',
  'getRecentPrioritizationFees',
  'getSignatureStatuses',
  'getSignaturesForAddress',
  'getSlot',
  'getSlotLeader',
  'getSlotLeaders',
  'getStakeMinimumDelegation',
  'getSupply',
  'getTokenAccountBalance',
  'getTokenAccountsByDelegate',
  'getTokenAccountsByOwner',
  'getTokenLargestAccounts',
  'getTokenSupply',
  'getTransaction',
  'getTransactionCount',
  'getVersion',
  'getVoteAccounts',
  'isBlockhashValid',
  'minimumLedgerSlot',
  'requestAirdrop',
  'sendTransaction',
  'simulateTransaction',
] as const satisfies readonly (keyof SolanaRpcSchema)[]

export const SOLANA_DAS_METHODS = [
  'getAsset',
  'getAssetBatch',
  'getAssetProof',
  'getAssetProofBatch',
  'getAssetsByAuthority',
  'getAssetsByCreator',
  'getAssetsByGroup',
  'getAssetsByOwner',
  'getNftEditions',
  'getSignaturesForAsset',
  'getTokenAccounts',
  'getTokensByDelegate',
  'getTokensByOwner',
  'searchAssets',
] as const satisfies readonly (keyof SolanaDasSchema)[]

export const SOLANA_HISTORY_METHODS = [
  'getTransactionsForAddress',
  'getTransfersByAddress',
] as const satisfies readonly (keyof SolanaHistorySchema)[]

export const SOLANA_LEADER_METHODS = [
  'getLeaderSlots',
  'getValidatorsInformation',
] as const satisfies readonly (keyof SolanaLeaderSchema)[]

export const SOLANA_ANALYTICS_METHODS = [
  'jetEpochSummary',
  'jetProgramStats',
  'jetSlotStats',
  'jetTopPrograms',
  'jetTpsTimeseries',
] as const satisfies readonly (keyof SolanaAnalyticsSchema)[]

const heavyRpcMethods = new Set<string>([
  'getPriorityFeeEstimate',
  'getProgramAccounts',
  'getProgramAccountsV2',
  'getTokenLargestAccounts',
])

const validateStandardBatch = (calls: readonly RpcBatchCall[]) => {
  let containsHeavy = false
  let containsStandard = false
  for (const call of calls) {
    if (heavyRpcMethods.has(call.method)) containsHeavy = true
    else containsStandard = true
  }
  if (containsHeavy && containsStandard) {
    throw new ErpcBatchPolicyError(
      'Solana indexed and standard RPC methods cannot share a batch',
    )
  }
}

const rejectLeaderBatch = (calls: readonly RpcBatchCall[]) => {
  if (calls.length > 0) {
    throw new ErpcBatchPolicyError('Leader RPC methods do not support batching')
  }
}

/** The type of `erpc.solana.rpc` with the documented results. */
export type TypedSolanaRpc = RpcNamespace<WithResults<SolanaRpcSchema, SolanaRpcResults>>

export interface SolanaClient {
  readonly analytics: RpcNamespace<SolanaAnalyticsSchema>
  readonly das: RpcNamespace<SolanaDasSchema>
  readonly history: RpcNamespace<SolanaHistorySchema>
  readonly leaders: RpcNamespace<SolanaLeaderSchema>
  readonly rpc: RpcNamespace<SolanaRpcSchema>
}

export const createSolanaClient = (
  transport: HttpJsonRpcTransport,
): SolanaClient => ({
  rpc: createRpcNamespace<SolanaRpcSchema>({
    transport,
    parameterMode: 'positional',
    validateBatch: validateStandardBatch,
  }),
  das: createRpcNamespace<SolanaDasSchema>({
    transport,
    parameterMode: 'named',
  }),
  history: createRpcNamespace<SolanaHistorySchema>({
    transport,
    parameterMode: 'positional',
  }),
  leaders: createRpcNamespace<SolanaLeaderSchema>({
    transport,
    parameterMode: 'positional',
    validateBatch: rejectLeaderBatch,
  }),
  analytics: createRpcNamespace<SolanaAnalyticsSchema>({
    transport,
    parameterMode: 'positional',
  }),
})
