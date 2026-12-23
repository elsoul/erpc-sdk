import type { JsonObject, JsonShape } from './types'

/**
 * AvalancheGo writes the integers and percentages of its own APIs as text, such as
 * `"26171043"` or `"99.6476"`. The fields that are numbers have the type `number`.
 * Amounts are in nAVAX, and times are seconds since 1970 unless they are a date.
 */
type AvalancheOwnerFields = {
  readonly addresses: readonly string[]
  readonly locktime: string
  readonly threshold: string
}

/** The addresses that own a reward, a balance, or a right, and how many must sign. */
export type AvalancheOwner = JsonShape<AvalancheOwnerFields>

export type AvalancheDelegator = JsonShape<{
  readonly endTime: string
  readonly nodeID: string
  readonly potentialReward?: string
  readonly rewardOwner?: AvalancheOwner
  readonly startTime: string
  readonly txID: string
  readonly weight: string
}>

/**
 * A validator of the Primary Network, of a subnet, or of an L1. A field that only some
 * of them have is optional: an L1 validator has no `txID`, and a validator of a
 * permissioned subnet has only its transaction, the period, and the weight.
 */
export type AvalancheValidator = JsonShape<{
  readonly accruedDelegateeReward?: string
  /** Millionths of the reward that a validator with automatic renewal stakes again. */
  readonly autoCompoundRewardShares?: string
  /** What an L1 validator has left for its continuous fee. */
  readonly balance?: string
  /** Whether the node that answers is connected to the validator now. */
  readonly connected?: boolean
  readonly deactivationOwner?: AvalancheOwner
  /** The percentage of a delegator's reward that the validator keeps. */
  readonly delegationFee?: string
  readonly delegationRewardOwner?: AvalancheOwner
  readonly delegatorCount?: string
  /** Only when the call names one node ID. */
  readonly delegators?: readonly AvalancheDelegator[]
  readonly delegatorWeight?: string
  readonly endTime?: string
  readonly minNonce?: string
  /** The length of the next period in seconds. Only with automatic renewal. */
  readonly nextPeriod?: string
  readonly nodeID: string
  readonly potentialReward?: string
  readonly publicKey?: string
  readonly remainingBalanceOwner?: AvalancheOwner
  readonly restakedDelegateeRewards?: string
  readonly restakedValidationRewards?: string
  readonly signer?: JsonShape<{
    readonly proofOfPossession: string
    readonly publicKey: string
  }>
  readonly startTime: string
  readonly txID?: string
  /** The percentage of the period that the node that answers saw the validator online. */
  readonly uptime?: string
  readonly validationID?: string
  readonly validationRewardOwner?: AvalancheOwner
  readonly validatorAuthority?: AvalancheOwner
  readonly weight: string
}>

/**
 * A transaction as the encoding `json` returns it. Its amounts are numbers, so read
 * those over 2^53 - 1 nAVAX with `sendExact()`.
 */
export type AvalancheTransaction = JsonShape<{
  /** Can be `null` for an asset that the genesis of the X-Chain created. */
  readonly credentials: readonly JsonObject[] | null
  readonly id: string
  readonly unsignedTx: JsonObject
}>

/** `tx` is hexadecimal text unless the call asked for the encoding `json`. */
export type AvalancheTransactionResult = JsonShape<{
  readonly encoding: string
  readonly tx: AvalancheTransaction | string
}>

/** `block` is hexadecimal text unless the call asked for the encoding `json`. */
export type AvalancheBlockResult = JsonShape<{
  readonly block: JsonObject | string
  readonly encoding: string
}>

/** To read the next page, pass `endIndex` as `startIndex`. */
export type AvalancheUtxoPage = JsonShape<{
  readonly encoding: string
  readonly endIndex: JsonShape<{ readonly address: string; readonly utxo: string }>
  readonly numFetched: string
  readonly utxos: readonly string[]
}>

type Height = JsonShape<{ readonly height: string }>
type TransactionId = JsonShape<{ readonly txID: string }>

/** The results of `erpc.avalanche.pChain` by method. `TypedErpcClient` returns them. */
export interface AvalanchePChainResults {
  readonly getAllValidatorsAt: JsonShape<{
    /** By subnet ID. Validators with the same key are one entry. */
    readonly validatorSets: Readonly<Record<string, JsonShape<{
      readonly totalWeight: string
      readonly validators: readonly JsonShape<{
        readonly nodeIDs: readonly string[]
        readonly publicKey: string
        readonly weight: string
      }>[]
    }>>>
  }>
  readonly getBlockchainStatus: JsonShape<{ readonly status: string }>
  readonly getBlockchains: JsonShape<{
    readonly blockchains: readonly JsonShape<{
      readonly id: string
      readonly name: string
      readonly subnetID: string
      readonly vmID: string
    }>[]
  }>
  readonly getCurrentSupply: JsonShape<{ readonly height: string; readonly supply: string }>
  readonly getCurrentValidators: JsonShape<{
    readonly validators: readonly AvalancheValidator[]
  }>
  readonly getFeeConfig: JsonShape<{
    readonly excessConversionConstant: number
    readonly maxCapacity: number
    readonly maxPerSecond: number
    readonly minPrice: number
    readonly targetPerSecond: number
    /** For bandwidth, database reads, database writes, and compute. */
    readonly weights: readonly number[]
  }>
  readonly getFeeState: JsonShape<{
    readonly capacity: number
    readonly excess: number
    readonly price: number
    readonly timestamp: string
  }>
  readonly getHeight: Height
  readonly getMinStake: JsonShape<{
    readonly minDelegatorStake: string
    readonly minValidatorStake: string
  }>
  readonly getRewardUTXOs: JsonShape<{
    readonly encoding: string
    readonly numFetched: string
    readonly utxos: readonly string[]
  }>
  readonly getStakingAssetID: JsonShape<{ readonly assetID: string }>
  readonly getSubnets: JsonShape<{
    /** `null` when the call names IDs and the node knows none of them. */
    readonly subnets: readonly JsonShape<{
      readonly controlKeys: readonly string[]
      readonly id: string
      readonly threshold: string
    }>[] | null
  }>
  readonly getTimestamp: JsonShape<{ readonly timestamp: string }>
  readonly getTotalStake: JsonShape<{
    /** @deprecated The same as `weight`. */
    readonly stake?: string
    readonly weight: string
  }>
  readonly getTx: AvalancheTransactionResult
  readonly getTxStatus: JsonShape<{
    /** Why the transaction was dropped. */
    readonly reason?: string
    readonly status: string
  }>
  readonly getUTXOs: AvalancheUtxoPage
  readonly getValidatorFeeConfig: JsonShape<{
    readonly capacity: number
    readonly excessConversionConstant: number
    readonly minPrice: number
    readonly target: number
  }>
  readonly getValidatorFeeState: JsonShape<{
    readonly excess: number
    readonly price: number
    readonly timestamp: string
  }>
  /** By node ID. */
  readonly getValidatorsAt: Readonly<Record<string, JsonShape<{
    readonly publicKey: string | null
    readonly weight: string
  }>>>
  readonly issueTx: TransactionId
  readonly sampleValidators: JsonShape<{ readonly validators: readonly string[] }>
  readonly validatedBy: JsonShape<{ readonly subnetID: string }>
  readonly validates: JsonShape<{ readonly blockchainIDs: readonly string[] }>
}

/** The results of `erpc.avalanche.xChain` by method. `TypedErpcClient` returns them. */
export interface AvalancheXChainResults {
  readonly getAssetDescription: JsonShape<{
    readonly assetID: string
    readonly denomination: string
    readonly name: string
    readonly symbol: string
  }>
  readonly getBlockByHeight: AvalancheBlockResult
  readonly getHeight: Height
  readonly getTx: AvalancheTransactionResult
  readonly getTxFee: JsonShape<{ readonly createAssetTxFee: string; readonly txFee: string }>
  readonly getUTXOs: AvalancheUtxoPage
  readonly issueTx: TransactionId
}

/** The results of `erpc.avalanche.avax` by method. `TypedErpcClient` returns them. */
export interface AvalancheAvaxResults {
  readonly getAtomicTx: JsonShape<{
    readonly blockHeight: string
    readonly encoding: string
    readonly tx: string
  }>
  readonly getUTXOs: AvalancheUtxoPage
  readonly issueTx: TransactionId
}

/** The results of `erpc.avalanche.proposerVm` by method. `TypedErpcClient` returns them. */
export interface AvalancheProposerVmResults {
  readonly getCurrentEpoch: JsonShape<{
    readonly number: string
    readonly pChainHeight: string
    readonly startTime: string
  }>
  readonly getProposedHeight: Height
}

/** The results of `erpc.avalanche.info` by method. `TypedErpcClient` returns them. */
export interface AvalancheInfoResults {
  /** The dates at which the upgrades of the network take effect. */
  readonly upgrades: JsonShape<{
    readonly apricotPhase1Time: string
    readonly apricotPhase2Time: string
    readonly apricotPhase3Time: string
    readonly apricotPhase4MinPChainHeight: number
    readonly apricotPhase4Time: string
    readonly apricotPhase5Time: string
    readonly apricotPhase6Time: string
    readonly apricotPhasePost6Time: string
    readonly apricotPhasePre6Time: string
    readonly banffTime: string
    readonly cortinaTime: string
    readonly cortinaXChainStopVertexID: string
    readonly durangoTime: string
    readonly etnaTime: string
    readonly fortunaTime: string
    /** In nanoseconds. */
    readonly graniteEpochDuration: number
    readonly graniteTime: string
    readonly heliconTime: string
    /** Since AvalancheGo v1.15.2. */
    readonly iglooTime?: string
  }>
}

/** A block or a transaction as the index holds it. */
export type AvalancheContainer = JsonShape<{
  readonly bytes: string
  readonly encoding: string
  readonly id: string
  /** How many containers the index accepted before this one. */
  readonly index: string
  readonly timestamp: string
}>

/** The results of `erpc.avalanche.index` by method. `TypedErpcClient` returns them. */
export interface AvalancheIndexResults {
  readonly getContainerByID: AvalancheContainer
  readonly getContainerByIndex: AvalancheContainer
  readonly getContainerRange: JsonShape<{
    readonly containers: readonly AvalancheContainer[]
  }>
  readonly getIndex: JsonShape<{ readonly index: string }>
  readonly getLastAccepted: AvalancheContainer
  readonly isAccepted: JsonShape<{ readonly isAccepted: boolean }>
}
