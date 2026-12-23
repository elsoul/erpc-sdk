// The calls of erpc.solana.history: their parameters and results.

import type { SolanaCommitment } from './solana_rpc'
import type { RpcMethodSpec } from './types'

export interface NumericFilter {
  readonly eq?: number
  readonly gt?: number
  readonly gte?: number
  readonly lt?: number
  readonly lte?: number
}

export interface AddressTransactionsOptions {
  readonly before?: string
  readonly commitment?: SolanaCommitment
  readonly encoding?: 'base58' | 'base64' | 'json'
  readonly filters?: Readonly<Record<string, unknown>>
  readonly limit?: number
  readonly maxSupportedTransactionVersion?: number
  readonly paginationToken?: string
  readonly sortOrder?: 'asc' | 'desc'
  readonly transactionDetails?: 'full' | 'signatures'
  readonly until?: string
}

export interface AddressTransaction {
  readonly blockTime: number | null
  readonly confirmationStatus: SolanaCommitment
  readonly err: unknown
  readonly memo: string | null
  readonly meta?: unknown
  readonly signature: string
  readonly slot: number
  readonly transaction?: unknown
  readonly transactionIndex: number
  readonly version?: unknown
  readonly [key: string]: unknown
}

export interface AddressTransactionPage {
  readonly data: readonly AddressTransaction[]
  readonly paginationToken: string | null
  readonly windowStart: number | null
}

export interface AddressTransfersOptions {
  readonly commitment?: SolanaCommitment
  readonly direction?: 'any' | 'in' | 'out'
  readonly filters?: {
    readonly amount?: NumericFilter
    readonly blockTime?: NumericFilter
    readonly slot?: NumericFilter
  }
  readonly limit?: number
  readonly mint?: string
  readonly paginationToken?: string
  readonly solMode?: 'merged' | 'separate'
  readonly sortOrder?: 'asc' | 'desc'
  readonly with?: string
}

export interface AddressTransfer {
  readonly amount: string
  readonly blockTime: number | null
  readonly confirmationStatus: 'finalized'
  readonly decimals: number
  readonly feeAmount: string | null
  readonly feeUiAmount: string | null
  readonly fromTokenAccount: string | null
  readonly fromUserAccount: string | null
  readonly innerInstructionIdx: number
  readonly instructionIdx: number
  readonly mint: string | null
  readonly signature: string
  readonly slot: number
  readonly toTokenAccount: string | null
  readonly toUserAccount: string | null
  readonly transactionIdx: number
  readonly type:
    | 'burn'
    | 'changeOwner'
    | 'mint'
    | 'transfer'
    | 'unwrap'
    | 'withdrawWithheldFee'
    | 'wrap'
  readonly uiAmount: string
  readonly [key: string]: unknown
}

export interface AddressTransferPage {
  readonly data: readonly AddressTransfer[]
  readonly paginationToken: string | null
  readonly windowStart: number | null
}

export interface SolanaHistorySchema {
  readonly getTransactionsForAddress: RpcMethodSpec<
    readonly [address: string, options?: AddressTransactionsOptions],
    AddressTransactionPage | null
  >
  readonly getTransfersByAddress: RpcMethodSpec<
    readonly [address: string, options?: AddressTransfersOptions],
    AddressTransferPage
  >
}
