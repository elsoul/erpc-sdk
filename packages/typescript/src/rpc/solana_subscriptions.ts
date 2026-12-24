// What the named Solana subscriptions take and send.

import type { SolanaAccount, SolanaContextual, SolanaKeyedAccount } from './solana_results'
import type { SolanaCommitment } from './solana_rpc'
import type { JsonShape, JsonValue } from './types'

/** A field without a name here is sent as it is. */
export interface SolanaSubscriptionOptions {
  readonly commitment?: SolanaCommitment
  /** Of `signatureSubscribe` only: notifies also when the node receives the transaction. */
  readonly enableReceivedNotification?: boolean
  readonly [field: string]: unknown
}

export type SolanaSlotNotification = JsonShape<{
  readonly parent: number
  readonly root: number
  readonly slot: number
}>

/** Every transaction except votes, every transaction, or those that mention one address. */
export type SolanaLogsFilter =
  | 'all'
  | 'allWithVotes'
  | { readonly mentions: readonly [address: string] }

/** `err` is null when the transaction succeeded. */
export type SolanaLogsNotification = SolanaContextual<JsonShape<{
  readonly err: JsonValue
  readonly logs: readonly string[]
  readonly signature: string
}>>

/** What `accountSubscribe` sends. The account has the fields that `getAccountInfo` gives. */
export type SolanaAccountNotification = SolanaContextual<SolanaAccount>

export type SolanaProgramNotification = SolanaContextual<SolanaKeyedAccount>

/** `err` is null when the transaction succeeded. */
export type SolanaSignatureNotification = SolanaContextual<JsonShape<{
  readonly err: JsonValue
}>>
