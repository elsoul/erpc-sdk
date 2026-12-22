import type { EthereumAddress, Hex } from './ethereum'
import type { JsonObject, JsonShape, JsonValue } from './types'

export type EthereumAccessList = readonly JsonShape<{
  readonly address: EthereumAddress
  readonly storageKeys: readonly Hex[]
}>[]

export type EthereumLog = JsonShape<{
  readonly address: EthereumAddress
  readonly blockHash: Hex | null
  readonly blockNumber: Hex | null
  readonly data: Hex
  readonly logIndex: Hex | null
  readonly removed?: boolean
  readonly topics: readonly Hex[]
  readonly transactionHash: Hex | null
  readonly transactionIndex: Hex | null
}>

/** A field that only some transaction types or chains have is optional. */
export type EthereumTransaction = JsonShape<{
  readonly accessList?: EthereumAccessList
  readonly blobVersionedHashes?: readonly Hex[]
  readonly blockHash: Hex | null
  readonly blockNumber: Hex | null
  readonly chainId?: Hex | null
  readonly from: EthereumAddress
  readonly gas: Hex
  readonly gasPrice?: Hex
  readonly hash: Hex
  readonly input: Hex
  readonly maxFeePerBlobGas?: Hex
  readonly maxFeePerGas?: Hex
  readonly maxPriorityFeePerGas?: Hex
  readonly nonce: Hex
  readonly r?: Hex
  readonly s?: Hex
  readonly to: EthereumAddress | null
  readonly transactionIndex: Hex | null
  readonly type?: Hex
  readonly v?: Hex
  readonly value: Hex
  readonly yParity?: Hex
}>

export type EthereumReceipt = JsonShape<{
  readonly blobGasPrice?: Hex
  readonly blobGasUsed?: Hex
  readonly blockHash: Hex
  readonly blockNumber: Hex
  readonly contractAddress: EthereumAddress | null
  readonly cumulativeGasUsed: Hex
  readonly effectiveGasPrice?: Hex
  readonly from: EthereumAddress
  readonly gasUsed: Hex
  readonly logs: readonly EthereumLog[]
  readonly logsBloom: Hex
  /** `0x1` when the transaction succeeded. Receipts of old blocks have `root`. */
  readonly status?: Hex
  readonly to: EthereumAddress | null
  readonly transactionHash: Hex
  readonly transactionIndex: Hex
  readonly type?: Hex
}>

export type EthereumWithdrawal = JsonShape<{
  readonly address: EthereumAddress
  readonly amount: Hex
  readonly index: Hex
  readonly validatorIndex: Hex
}>

/** A pending block has null where the value is not known yet. */
export type EthereumBlock = JsonShape<{
  readonly baseFeePerGas?: Hex
  readonly blobGasUsed?: Hex
  readonly difficulty?: Hex
  readonly excessBlobGas?: Hex
  readonly extraData: Hex
  readonly gasLimit: Hex
  readonly gasUsed: Hex
  readonly hash: Hex | null
  readonly logsBloom: Hex | null
  readonly miner: EthereumAddress | null
  readonly mixHash?: Hex
  readonly nonce?: Hex | null
  readonly number: Hex | null
  readonly parentBeaconBlockRoot?: Hex
  readonly parentHash: Hex
  readonly receiptsRoot: Hex
  readonly sha3Uncles: Hex
  readonly size: Hex
  readonly stateRoot: Hex
  readonly timestamp: Hex
  /** Whole transactions when the call asked for them, otherwise their hashes. */
  readonly transactions: readonly EthereumTransaction[] | readonly Hex[]
  readonly transactionsRoot: Hex
  readonly uncles: readonly Hex[]
  readonly withdrawals?: readonly EthereumWithdrawal[]
  readonly withdrawalsRoot?: Hex
}>

export type EthereumFeeHistory = JsonShape<{
  readonly baseFeePerBlobGas?: readonly Hex[]
  readonly baseFeePerGas?: readonly Hex[]
  readonly blobGasUsedRatio?: readonly number[]
  readonly gasUsedRatio: readonly number[] | null
  readonly oldestBlock: Hex
  readonly reward?: readonly (readonly Hex[])[] | null
}>

export type EthereumAccessListResult = JsonShape<{
  readonly accessList: EthereumAccessList
  /** Why the call would fail. */
  readonly error?: string
  readonly gasUsed: Hex
}>

export type EthereumProof = JsonShape<{
  readonly accountProof: readonly Hex[]
  readonly address: EthereumAddress
  readonly balance: Hex
  readonly codeHash: Hex
  readonly nonce: Hex
  readonly storageHash: Hex
  readonly storageProof: readonly JsonShape<{
    readonly key: string
    readonly proof: readonly Hex[]
    readonly value: Hex
  }>[]
}>

export type EthereumSyncStatus = JsonShape<{
  readonly currentBlock: Hex
  readonly highestBlock: Hex
  readonly startingBlock: Hex
}>

export type EthereumTxpoolStatus = JsonShape<{
  readonly pending: Hex
  readonly queued: Hex
}>

type ByAddressAndNonce<TValue> = Readonly<Record<string, Readonly<Record<string, TValue>>>>

export type EthereumTxpoolContent = JsonShape<{
  readonly pending: ByAddressAndNonce<EthereumTransaction>
  readonly queued: ByAddressAndNonce<EthereumTransaction>
}>

export type EthereumTxpoolSummary = JsonShape<{
  readonly pending: ByAddressAndNonce<string>
  readonly queued: ByAddressAndNonce<string>
}>

/** One step of a transaction as the `trace_` methods return it. */
export type EthereumTrace = JsonShape<{
  readonly action: JsonObject
  readonly blockHash?: Hex | null
  readonly blockNumber?: number | null
  readonly error?: string | null
  readonly result?: JsonValue
  readonly subtraces: number
  readonly traceAddress: readonly number[]
  readonly transactionHash?: Hex | null
  readonly transactionPosition?: number | null
  readonly type: string
}>
