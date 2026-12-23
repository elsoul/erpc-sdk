// The calls of erpc.solana.analytics: their parameters and results.

import type { RpcMethodSpec } from './types'

export type AnalyticsTimeBound = number | string

export interface TopProgramsOptions {
  readonly includeVotes?: boolean
  readonly limit?: number
  readonly since?: AnalyticsTimeBound
  readonly until?: AnalyticsTimeBound
}

export interface TopProgramRow {
  readonly errors: string
  readonly invocations: string
  readonly program: string
  readonly total_cus: string
  readonly [key: string]: unknown
}

export type SlotStatsOptions =
  | { readonly slot: number }
  | { readonly fromSlot: number; readonly toSlot: number }

export interface SlotStatsRow {
  readonly block_time: number
  readonly non_vote_transaction_count: number
  readonly slot: number
  readonly transaction_count: number
  readonly vote_transaction_count: number
  readonly [key: string]: unknown
}

export interface TpsTimeseriesOptions {
  readonly bucketSec?: number
  readonly from: AnalyticsTimeBound
  readonly to: AnalyticsTimeBound
}

export interface TpsBucket {
  readonly bucket: number
  readonly non_vote_tps: number
  readonly total_tps: number
  readonly [key: string]: unknown
}

export interface EpochSummary {
  readonly distinct_programs: string
  readonly epoch: number
  readonly first_block_time: number
  readonly last_block_time: number
  readonly non_vote_txs: string
  readonly program_invocations: string
  readonly slots: string
  readonly total_txs: string
  readonly vote_txs: string
  readonly [key: string]: unknown
}

export interface ProgramStatsOptions {
  readonly bucketSec?: number
  readonly programIdBase58: string
  readonly since?: AnalyticsTimeBound
  readonly until?: AnalyticsTimeBound
}

export interface ProgramStatsBucket {
  readonly bucket: number
  readonly errors: string
  readonly invocations: string
  readonly total_cus: string
  readonly [key: string]: unknown
}

export interface SolanaAnalyticsSchema {
  readonly jetEpochSummary: RpcMethodSpec<
    readonly [options: { readonly epoch: number }],
    EpochSummary | null
  >
  readonly jetProgramStats: RpcMethodSpec<
    readonly [options: ProgramStatsOptions],
    readonly ProgramStatsBucket[]
  >
  readonly jetSlotStats: RpcMethodSpec<
    readonly [options: SlotStatsOptions],
    readonly SlotStatsRow[]
  >
  readonly jetTopPrograms: RpcMethodSpec<
    readonly [options: TopProgramsOptions],
    readonly TopProgramRow[]
  >
  readonly jetTpsTimeseries: RpcMethodSpec<
    readonly [options: TpsTimeseriesOptions],
    readonly TpsBucket[]
  >
}
