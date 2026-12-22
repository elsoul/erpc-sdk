import type { SolanaCommitment, SolanaContextResult, SolanaEncoding } from './solana'
import type { JsonObject, JsonShape, JsonValue } from './types'

export type SolanaContextual<TValue> = JsonShape<SolanaContextResult<TValue>>

/** The account data in the encoding the call asked for. */
export type SolanaAccountData =
  | string
  | readonly [data: string, encoding: SolanaEncoding]
  | JsonShape<{
      readonly parsed: JsonValue
      readonly program: string
      readonly space: number
    }>

export type SolanaAccount = JsonShape<{
  readonly data: SolanaAccountData
  readonly executable: boolean
  readonly lamports: number
  readonly owner: string
  readonly rentEpoch: number
  readonly space?: number | null
}>

export type SolanaKeyedAccount = JsonShape<{
  readonly account: SolanaAccount
  readonly pubkey: string
}>

export type SolanaTokenAmount = JsonShape<{
  /** The amount in base units, as a decimal string. */
  readonly amount: string
  readonly decimals: number
  readonly uiAmount: number | null
  readonly uiAmountString: string
}>

export type SolanaTokenHolder = SolanaTokenAmount & { readonly address: string }

export type SolanaTokenBalance = JsonShape<{
  readonly accountIndex: number
  readonly mint: string
  readonly owner?: string
  readonly programId?: string
  readonly uiTokenAmount: SolanaTokenAmount
}>

export type SolanaReward = JsonShape<{
  readonly commission?: number | null
  readonly lamports: number
  readonly postBalance: number
  readonly pubkey: string
  readonly rewardType?: string | null
}>

export type SolanaReturnData = JsonShape<{
  readonly data: readonly [data: string, encoding: 'base64']
  readonly programId: string
}>

export type SolanaTransactionMeta = JsonShape<{
  readonly computeUnitsConsumed?: number
  /** Null when the transaction succeeded. */
  readonly err: JsonValue
  readonly fee: number
  readonly innerInstructions?: readonly JsonObject[] | null
  readonly loadedAddresses?: JsonShape<{
    readonly readonly: readonly string[]
    readonly writable: readonly string[]
  }>
  readonly logMessages?: readonly string[] | null
  readonly postBalances: readonly number[]
  readonly postTokenBalances?: readonly SolanaTokenBalance[] | null
  readonly preBalances: readonly number[]
  readonly preTokenBalances?: readonly SolanaTokenBalance[] | null
  readonly returnData?: SolanaReturnData | null
  readonly rewards?: readonly SolanaReward[] | null
}>

/** The transaction in the encoding the call asked for. */
export type SolanaEncodedTransaction =
  | string
  | readonly [data: string, encoding: SolanaEncoding]
  | JsonShape<{
      readonly message: JsonShape<{
        /** Addresses, or objects with a `pubkey` in the `jsonParsed` encoding. */
        readonly accountKeys: readonly JsonValue[]
        readonly instructions: readonly JsonObject[]
        readonly recentBlockhash: string
      }>
      readonly signatures: readonly string[]
    }>

export type SolanaTransaction = JsonShape<{
  readonly blockTime?: number | null
  readonly meta: SolanaTransactionMeta | null
  readonly slot: number
  readonly transaction: SolanaEncodedTransaction
  readonly version?: 'legacy' | number
}>

/** `signatures` or `transactions` is present as `transactionDetails` asked. */
export type SolanaBlock = JsonShape<{
  readonly blockHeight: number | null
  readonly blockTime: number | null
  readonly blockhash: string
  readonly parentSlot: number
  readonly previousBlockhash: string
  readonly rewards?: readonly SolanaReward[]
  readonly signatures?: readonly string[]
  readonly transactions?: readonly JsonShape<{
    readonly meta: SolanaTransactionMeta | null
    readonly transaction:
      | SolanaEncodedTransaction
      | JsonShape<{
          readonly accountKeys: readonly JsonObject[]
          readonly signatures: readonly string[]
        }>
    readonly version?: 'legacy' | number
  }>[]
}>

export type SolanaBlockCommitment = JsonShape<{
  readonly commitment: readonly number[] | null
  readonly totalStake: number
}>

export type SolanaBlockProduction = JsonShape<{
  /** Leader slots and blocks produced, by validator identity. */
  readonly byIdentity: Readonly<Record<string, readonly [leaderSlots: number, blocks: number]>>
  readonly range: JsonShape<{
    readonly firstSlot: number
    readonly lastSlot: number
  }>
}>

export type SolanaClusterNode = JsonShape<{
  readonly featureSet?: number | null
  readonly gossip?: string | null
  readonly pubkey: string
  readonly rpc?: string | null
  readonly shredVersion?: number | null
  readonly tpu?: string | null
  readonly tpuQuic?: string | null
  readonly version?: string | null
}>

export type SolanaEpochInfo = JsonShape<{
  readonly absoluteSlot: number
  readonly blockHeight: number
  readonly epoch: number
  readonly slotIndex: number
  readonly slotsInEpoch: number
  readonly transactionCount?: number | null
}>

export type SolanaEpochSchedule = JsonShape<{
  readonly firstNormalEpoch: number
  readonly firstNormalSlot: number
  readonly leaderScheduleSlotOffset: number
  readonly slotsPerEpoch: number
  readonly warmup: boolean
}>

export type SolanaSnapshotSlots = JsonShape<{
  readonly full: number
  readonly incremental?: number | null
}>

export type SolanaInflationGovernor = JsonShape<{
  readonly foundation: number
  readonly foundationTerm: number
  readonly initial: number
  readonly taper: number
  readonly terminal: number
}>

export type SolanaInflationRate = JsonShape<{
  readonly epoch: number
  readonly foundation: number
  readonly total: number
  readonly validator: number
}>

export type SolanaInflationReward = JsonShape<{
  readonly amount: number
  readonly commission?: number | null
  readonly effectiveSlot: number
  readonly epoch: number
  readonly postBalance: number
}>

export type SolanaLargeAccount = JsonShape<{
  readonly address: string
  readonly lamports: number
}>

export type SolanaLatestBlockhash = JsonShape<{
  readonly blockhash: string
  readonly lastValidBlockHeight: number
}>

export type SolanaPerformanceSample = JsonShape<{
  readonly numNonVoteTransactions?: number | null
  readonly numSlots: number
  readonly numTransactions: number
  readonly samplePeriodSecs: number
  readonly slot: number
}>

export type SolanaPrioritizationFee = JsonShape<{
  readonly prioritizationFee: number
  readonly slot: number
}>

export type SolanaSignatureStatus = JsonShape<{
  readonly confirmationStatus?: SolanaCommitment | null
  readonly confirmations: number | null
  /** Null when the transaction succeeded. */
  readonly err: JsonValue
  readonly slot: number
}>

export type SolanaSignatureInfo = JsonShape<{
  readonly blockTime?: number | null
  readonly confirmationStatus?: SolanaCommitment | null
  /** Null when the transaction succeeded. */
  readonly err: JsonValue
  readonly memo: string | null
  readonly signature: string
  readonly slot: number
}>

export type SolanaSupply = JsonShape<{
  readonly circulating: number
  readonly nonCirculating: number
  readonly nonCirculatingAccounts: readonly string[]
  readonly total: number
}>

export type SolanaVersion = JsonShape<{
  readonly 'feature-set'?: number | null
  readonly 'solana-core': string
}>

export type SolanaVoteAccount = JsonShape<{
  readonly activatedStake: number
  readonly commission: number
  readonly epochCredits: readonly (readonly [epoch: number, credits: number, previousCredits: number])[]
  readonly epochVoteAccount: boolean
  readonly lastVote: number
  readonly nodePubkey: string
  readonly rootSlot: number
  readonly votePubkey: string
}>

export type SolanaVoteAccounts = JsonShape<{
  readonly current: readonly SolanaVoteAccount[]
  readonly delinquent: readonly SolanaVoteAccount[]
}>

export type SolanaSimulation = JsonShape<{
  readonly accounts?: readonly (SolanaAccount | null)[] | null
  /** Null when the simulation succeeded. */
  readonly err: JsonValue
  readonly innerInstructions?: readonly JsonObject[] | null
  readonly logs: readonly string[] | null
  readonly replacementBlockhash?: SolanaLatestBlockhash | null
  readonly returnData?: SolanaReturnData | null
  readonly unitsConsumed?: number | null
}>

/** The documented results by method. `TypedErpcClient` returns them. */
export interface SolanaRpcResults {
  readonly getAccountInfo: SolanaContextual<SolanaAccount | null>
  readonly getBlock: SolanaBlock | null
  readonly getBlockCommitment: SolanaBlockCommitment
  readonly getBlockProduction: SolanaContextual<SolanaBlockProduction>
  readonly getClusterNodes: readonly SolanaClusterNode[]
  readonly getEpochInfo: SolanaEpochInfo
  readonly getEpochSchedule: SolanaEpochSchedule
  readonly getHighestSnapshotSlot: SolanaSnapshotSlots
  readonly getIdentity: JsonShape<{ readonly identity: string }>
  readonly getInflationGovernor: SolanaInflationGovernor
  readonly getInflationRate: SolanaInflationRate
  readonly getInflationReward: readonly (SolanaInflationReward | null)[]
  readonly getLargestAccounts: SolanaContextual<readonly SolanaLargeAccount[]>
  readonly getLatestBlockhash: SolanaContextual<SolanaLatestBlockhash>
  readonly getLeaderSchedule: Readonly<Record<string, readonly number[]>> | null
  readonly getMultipleAccounts: SolanaContextual<readonly (SolanaAccount | null)[]>
  readonly getParsedTransaction: SolanaTransaction | null
  /** The second form is the answer to a call with `withContext`. */
  readonly getProgramAccounts:
    | readonly SolanaKeyedAccount[]
    | SolanaContextual<readonly SolanaKeyedAccount[]>
  readonly getRecentPerformanceSamples: readonly SolanaPerformanceSample[]
  readonly getRecentPrioritizationFees: readonly SolanaPrioritizationFee[]
  readonly getSignatureStatuses: SolanaContextual<readonly (SolanaSignatureStatus | null)[]>
  readonly getSignaturesForAddress: readonly SolanaSignatureInfo[]
  readonly getSupply: SolanaContextual<SolanaSupply>
  readonly getTokenAccountBalance: SolanaContextual<SolanaTokenAmount>
  readonly getTokenAccountsByDelegate: SolanaContextual<readonly SolanaKeyedAccount[]>
  readonly getTokenAccountsByOwner: SolanaContextual<readonly SolanaKeyedAccount[]>
  readonly getTokenLargestAccounts: SolanaContextual<readonly SolanaTokenHolder[]>
  readonly getTokenSupply: SolanaContextual<SolanaTokenAmount>
  readonly getTransaction: SolanaTransaction | null
  readonly getVersion: SolanaVersion
  readonly getVoteAccounts: SolanaVoteAccounts
  readonly simulateTransaction: SolanaContextual<SolanaSimulation>
}
