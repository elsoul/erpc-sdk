// The calls of erpc.solana.leaders: their parameters and results.

import type { RpcMethodSpec } from './types'

export interface PingMeasurement {
  readonly city: string | null
  readonly country: string | null
  readonly fromIp: string | null
  readonly icmpReplied: boolean
  readonly lat: number | null
  readonly lon: number | null
  readonly measuredAt: string | null
  readonly ms: number | null
  readonly org: string | null
  readonly postal: string | null
  readonly region: string | null
  readonly timezone: string | null
  readonly [key: string]: unknown
}

export interface LeaderSlot {
  readonly epoch: number
  readonly featureSet: string | null
  readonly gossipPort: number | null
  readonly gossipUpdatedAt: string | null
  readonly identity: string
  readonly ipAddress: string | null
  readonly leaderCity: string | null
  readonly leaderCountry: string | null
  readonly leaderLat: number | null
  readonly leaderLon: number | null
  readonly leaderOrg: string | null
  readonly leaderRegion: string | null
  readonly leaderTimezone: string | null
  readonly pingToLeaders: readonly PingMeasurement[]
  readonly rpcAddress: string | null
  readonly slot: string
  readonly stakeWeight: number
  readonly tpuPort: number | null
  readonly tpuQuicPort: number | null
  readonly version: string | null
  readonly [key: string]: unknown
}

export interface LeaderSlotsResult {
  readonly data: readonly LeaderSlot[]
  readonly message: string
  readonly success: boolean
  readonly total: number
  readonly [key: string]: unknown
}

export interface ValidatorInformation
  extends Omit<LeaderSlot, 'epoch' | 'slot'> {
  readonly gossipNodeId: number | null
  readonly slotCount: number
}

export interface ValidatorsInformationOptions {
  readonly country?: string
  readonly limit?: number
  readonly region?: string
}

export interface ValidatorsInformationResult {
  readonly data: readonly ValidatorInformation[]
  readonly epoch: number
  readonly message: string
  readonly success: boolean
  readonly total: number
  readonly totalValidators: number
  readonly [key: string]: unknown
}

export interface SolanaLeaderSchema {
  readonly getLeaderSlots: RpcMethodSpec<
    readonly [slot: number],
    LeaderSlotsResult
  >
  readonly getValidatorsInformation: RpcMethodSpec<
    readonly [options: ValidatorsInformationOptions],
    ValidatorsInformationResult
  >
}
