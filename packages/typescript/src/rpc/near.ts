import {
  NEAR_DOCUMENTED_METHODS,
  NEAR_EXTENDED_CALLS,
  type NearExtendedMethods,
} from '../generated/documented_rpc_methods'
import { ErpcConfigError, ErpcInvalidResponseError } from '../errors'
import {
  PendingRpcBatchRequest,
  PendingRpcRequest,
  type JsonRpcTransport,
} from './client'
import { listMethods } from './documented'
import {
  checkedResult,
  createServiceMethods,
  type ServiceSelectors,
} from './service'
import type { JsonRpcParams, RpcBatchCall, RpcSendOptions } from './types'

export const NEAR_RPC_METHODS = /* @__PURE__ */ listMethods(NEAR_DOCUMENTED_METHODS)

/** The wire name of a documented NEAR method. */
export type NearRpcMethod = (typeof NEAR_DOCUMENTED_METHODS)[number]

const U64_MAX = 18_446_744_073_709_551_615n

export class NearJsonNumber {
  readonly value: string

  constructor(value: string) {
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(value)) {
      throw new ErpcInvalidResponseError()
    }
    this.value = value
    Object.freeze(this)
  }

  toString(): string { return this.value }
}

export type NearJsonPrimitive = boolean | null | string | NearJsonNumber
export type NearJsonValue =
  | NearJsonPrimitive
  | readonly NearJsonValue[]
  | { readonly [key: string]: NearJsonValue }

export type NearFinality = 'final' | 'optimistic'
export type NearBlockId = string | bigint
export type NearBlockReference =
  | { readonly finality: NearFinality }
  | { readonly blockId: NearBlockId }

/** One chunk, by its own hash or by its block and shard. */
export type NearChunkReference =
  | { readonly chunkId: string }
  | { readonly blockId: NearBlockId; readonly shardId: number | bigint }

/** One epoch, by its own hash or by its last block. */
export type NearEpochReference =
  | { readonly epochId: string }
  | { readonly blockId: NearBlockId }

/** One transaction, by its hash and sender or as the signed bytes. */
export type NearTransactionReference =
  | { readonly hash: string; readonly senderAccountId: string }
  | { readonly signedTxBase64: string }

export interface NearAccessKeyReference {
  readonly accountId: string
  readonly publicKey: string
}

/** How far a transaction must have run before the node answers. */
export type NearWaitUntil =
  | 'NONE'
  | 'INCLUDED'
  | 'EXECUTED_OPTIMISTIC'
  | 'INCLUDED_FINAL'
  | 'EXECUTED'
  | 'FINAL'

export interface NearSyncInfo {
  readonly latestBlockHash: string
  readonly latestBlockHeight: bigint
  readonly latestBlockTime: string
  readonly latestStateRoot: string
  readonly syncing: boolean
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

export interface NearNodeVersion {
  readonly version: string
  readonly build: string
  readonly rustcVersion?: string
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

export interface NearStatus {
  readonly chainId: string
  readonly genesisHash: string
  readonly latestProtocolVersion: bigint
  readonly protocolVersion: bigint
  readonly syncInfo: NearSyncInfo
  readonly version: NearNodeVersion
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

export interface NearBlockHeader {
  readonly hash: string
  readonly height: bigint
  readonly prevHash: string
  readonly timestamp: bigint
  readonly timestampNanosec: string
  readonly gasPrice: string
  readonly totalSupply: string
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

export interface NearBlockView {
  readonly author: string
  readonly header: NearBlockHeader
  readonly chunks: readonly NearJsonValue[]
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

export interface NearAccountView {
  readonly amount: string
  readonly locked: string
  readonly codeHash: string
  readonly storageUsage: bigint
  readonly storagePaidAt?: bigint
  readonly blockHeight: bigint
  readonly blockHash: string
  readonly state?: string
  readonly bootstrapNonce?: bigint
  readonly globalContractAccountId?: string
  readonly globalContractHash?: string
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

export interface NearRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

/** The three reads every release has offered. */
export interface NearReadRpcClient {
  readonly endpoint: string
  status(): PendingRpcRequest<NearStatus>
  block(reference: NearBlockReference): PendingRpcRequest<NearBlockView>
  viewAccount(accountId: string, reference: NearBlockReference): PendingRpcRequest<NearAccountView>
}

export interface NearRpcClient extends NearReadRpcClient, NearExtendedMethods {
  /** Calls a documented method by its wire name. */
  request(method: NearRpcMethod, params?: JsonRpcParams): PendingRpcRequest<NearJsonValue>
  /** Calls any method the endpoint accepts. */
  raw(method: string, params?: JsonRpcParams): PendingRpcRequest<NearJsonValue>
  /** Sends up to 100 calls in one request; results come back in call order. */
  batch(calls: readonly RpcBatchCall[]): PendingRpcBatchRequest<readonly NearJsonValue[]>
}

export interface ErpcNearClient { readonly rpc: NearRpcClient }

const invalid = (): ErpcInvalidResponseError => new ErpcInvalidResponseError()

const freezeValue = (value: NearJsonValue): NearJsonValue => {
  if (value instanceof NearJsonNumber || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    value.forEach((item) => freezeValue(item))
    return Object.freeze(value)
  }
  for (const item of Object.values(value)) freezeValue(item)
  return Object.freeze(value)
}

const objectValue = (value: NearJsonValue): Record<string, NearJsonValue> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || value instanceof NearJsonNumber) throw invalid()
  return value as Record<string, NearJsonValue>
}

const stringValue = (value: NearJsonValue | undefined): string => {
  if (typeof value !== 'string') throw invalid()
  return value
}

const booleanValue = (value: NearJsonValue | undefined): boolean => {
  if (typeof value !== 'boolean') throw invalid()
  return value
}

const bigintValue = (value: NearJsonValue | undefined): bigint => {
  if (!(value instanceof NearJsonNumber) || !/^(?:0|[1-9]\d*)$/u.test(value.value)) throw invalid()
  const result = BigInt(value.value)
  if (result > U64_MAX) throw invalid()
  return result
}

const optionalBigint = (object: Record<string, NearJsonValue>, key: string): bigint | undefined =>
  Object.prototype.hasOwnProperty.call(object, key)
    ? object[key] === null ? undefined : bigintValue(object[key])
    : undefined

const optionalString = (object: Record<string, NearJsonValue>, key: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(object, key)
    ? object[key] === null ? undefined : stringValue(object[key])
    : undefined

const requiredJson = (object: Record<string, NearJsonValue>, key: string): NearJsonValue => {
  const value = object[key]
  if (value === undefined) throw invalid()
  return value
}

const additional = (
  object: Record<string, NearJsonValue>,
  known: readonly string[],
): Readonly<Record<string, NearJsonValue>> => {
  const result: Record<string, NearJsonValue> = {}
  for (const [key, value] of Object.entries(object)) {
    if (known.includes(key)) continue
    Object.defineProperty(result, key, {
      configurable: true,
      enumerable: true,
      value: freezeValue(value),
      writable: true,
    })
  }
  return Object.freeze(result)
}

const decodeSyncInfo = (value: NearJsonValue): NearSyncInfo => {
  const object = objectValue(value)
  return Object.freeze({
    latestBlockHash: stringValue(object.latest_block_hash),
    latestBlockHeight: bigintValue(object.latest_block_height),
    latestBlockTime: stringValue(object.latest_block_time),
    latestStateRoot: stringValue(object.latest_state_root),
    syncing: booleanValue(object.syncing),
    additional: additional(object, [
      'latest_block_hash', 'latest_block_height', 'latest_block_time',
      'latest_state_root', 'syncing',
    ]),
  })
}

const decodeNodeVersion = (value: NearJsonValue): NearNodeVersion => {
  const object = objectValue(value)
  const rustcVersion = optionalString(object, 'rustc_version')
  return Object.freeze({
    version: stringValue(object.version),
    build: stringValue(object.build),
    ...(rustcVersion === undefined ? {} : { rustcVersion }),
    additional: additional(object, ['version', 'build', 'rustc_version']),
  })
}

const decodeStatus = (value: NearJsonValue): NearStatus => {
  const object = objectValue(value)
  return Object.freeze({
    chainId: stringValue(object.chain_id),
    genesisHash: stringValue(object.genesis_hash),
    latestProtocolVersion: bigintValue(object.latest_protocol_version),
    protocolVersion: bigintValue(object.protocol_version),
    syncInfo: decodeSyncInfo(requiredJson(object, 'sync_info')),
    version: decodeNodeVersion(requiredJson(object, 'version')),
    additional: additional(object, [
      'chain_id', 'genesis_hash', 'latest_protocol_version',
      'protocol_version', 'sync_info', 'version',
    ]),
  })
}

const decodeHeader = (value: NearJsonValue): NearBlockHeader => {
  const object = objectValue(value)
  return Object.freeze({
    hash: stringValue(object.hash),
    height: bigintValue(object.height),
    prevHash: stringValue(object.prev_hash),
    timestamp: bigintValue(object.timestamp),
    timestampNanosec: stringValue(object.timestamp_nanosec),
    gasPrice: stringValue(object.gas_price),
    totalSupply: stringValue(object.total_supply),
    additional: additional(object, [
      'hash', 'height', 'prev_hash', 'timestamp', 'timestamp_nanosec',
      'gas_price', 'total_supply',
    ]),
  })
}

const decodeBlock = (value: NearJsonValue): NearBlockView => {
  const object = objectValue(value)
  if (!Array.isArray(object.chunks)) throw invalid()
  return Object.freeze({
    author: stringValue(object.author),
    header: decodeHeader(requiredJson(object, 'header')),
    chunks: Object.freeze(object.chunks.map((item) => freezeValue(item))),
    additional: additional(object, ['author', 'header', 'chunks']),
  })
}

const decodeAccount = (value: NearJsonValue): NearAccountView => {
  const object = objectValue(value)
  const storagePaidAt = optionalBigint(object, 'storage_paid_at')
  const state = optionalString(object, 'state')
  const bootstrapNonce = optionalBigint(object, 'bootstrap_nonce')
  const globalContractAccountId = optionalString(object, 'global_contract_account_id')
  const globalContractHash = optionalString(object, 'global_contract_hash')
  return Object.freeze({
    amount: stringValue(object.amount),
    locked: stringValue(object.locked),
    codeHash: stringValue(object.code_hash),
    storageUsage: bigintValue(object.storage_usage),
    ...(storagePaidAt === undefined ? {} : { storagePaidAt }),
    blockHeight: bigintValue(object.block_height),
    blockHash: stringValue(object.block_hash),
    ...(state === undefined ? {} : { state }),
    ...(bootstrapNonce === undefined ? {} : { bootstrapNonce }),
    ...(globalContractAccountId === undefined ? {} : { globalContractAccountId }),
    ...(globalContractHash === undefined ? {} : { globalContractHash }),
    additional: additional(object, [
      'amount', 'locked', 'code_hash', 'storage_usage', 'storage_paid_at',
      'block_height', 'block_hash', 'state', 'bootstrap_nonce',
      'global_contract_account_id', 'global_contract_hash',
    ]),
  })
}

const selector = (reference: NearBlockReference): Record<string, string | bigint> => {
  if (typeof reference !== 'object' || reference === null || Array.isArray(reference)) throw new ErpcConfigError('NEAR block reference is invalid')
  const keys = Object.keys(reference)
  if (keys.length !== 1) throw new ErpcConfigError('NEAR block reference requires exactly one selector')
  if (keys[0] === 'finality') {
    const finality = (reference as { readonly finality?: unknown }).finality
    if (finality !== 'final' && finality !== 'optimistic') throw new ErpcConfigError('NEAR finality is invalid')
    return { finality }
  }
  if (keys[0] === 'blockId') {
    const blockId = (reference as { readonly blockId?: unknown }).blockId
    if (typeof blockId === 'string') return { block_id: blockId }
    if (typeof blockId === 'bigint' && blockId >= 0n && blockId <= U64_MAX) return { block_id: blockId }
  }
  throw new ErpcConfigError('NEAR block reference is invalid')
}

const blockIdParameter = (blockId: unknown): string | bigint => {
  if (typeof blockId === 'string') return blockId
  if (typeof blockId === 'bigint' && blockId >= 0n && blockId <= U64_MAX) return blockId
  throw new ErpcConfigError('NEAR block ID is invalid')
}

const textParameter = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.length === 0) throw new ErpcConfigError(`NEAR ${label} is invalid`)
  return value
}

const u64Parameter = (value: unknown, label: string): number | bigint => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  if (typeof value === 'bigint' && value >= 0n && value <= U64_MAX) return value
  throw new ErpcConfigError(`NEAR ${label} is invalid`)
}

/** Reads a reference that must hold exactly the members of one of its forms. */
const members = (
  reference: unknown,
  label: string,
  forms: readonly (readonly string[])[],
): Readonly<Record<string, unknown>> => {
  if (typeof reference === 'object' && reference !== null) {
    const keys = Object.keys(reference).sort().join()
    if (forms.some((form) => [...form].sort().join() === keys)) {
      return reference as Readonly<Record<string, unknown>>
    }
  }
  throw new ErpcConfigError(`NEAR ${label} reference is invalid`)
}

const WAIT_UNTIL: readonly string[] = [
  'NONE', 'INCLUDED', 'EXECUTED_OPTIMISTIC', 'INCLUDED_FINAL', 'EXECUTED', 'FINAL',
] satisfies readonly NearWaitUntil[]

const SELECTORS: ServiceSelectors = {
  integer: (value: number | bigint | undefined, wireName: string) =>
    value === undefined ? {} : { [wireName]: u64Parameter(value, wireName) },
  'near-access-keys': (keys: readonly NearAccessKeyReference[]) => ({
    keys: keys.map((key) => {
      const { accountId, publicKey } = members(key, 'access key', [['accountId', 'publicKey']])
      return {
        account_id: textParameter(accountId, 'account ID'),
        public_key: textParameter(publicKey, 'public key'),
      }
    }),
  }),
  'near-block': (reference: NearBlockReference) => selector(reference),
  // The node reads an explicit null as "the latest block".
  'near-block-id': (blockId: NearBlockId | undefined) => ({
    block_id: blockId === undefined ? null : blockIdParameter(blockId),
  }),
  'near-chunk': (reference: NearChunkReference) => {
    const chunk = members(reference, 'chunk', [['chunkId'], ['blockId', 'shardId']])
    return 'chunkId' in chunk
      ? { chunk_id: textParameter(chunk.chunkId, 'chunk ID') }
      : { block_id: blockIdParameter(chunk.blockId), shard_id: u64Parameter(chunk.shardId, 'shard ID') }
  },
  'near-epoch': (reference: NearEpochReference | undefined) => {
    if (reference === undefined) return { latest: null }
    const epoch = members(reference, 'epoch', [['epochId'], ['blockId']])
    return 'epochId' in epoch
      ? { epoch_id: textParameter(epoch.epochId, 'epoch ID') }
      : { block_id: blockIdParameter(epoch.blockId) }
  },
  'near-transaction': (reference: NearTransactionReference) => {
    const transaction = members(reference, 'transaction', [['hash', 'senderAccountId'], ['signedTxBase64']])
    return 'signedTxBase64' in transaction
      ? { signed_tx_base64: textParameter(transaction.signedTxBase64, 'signed transaction') }
      : {
          tx_hash: textParameter(transaction.hash, 'transaction hash'),
          sender_account_id: textParameter(transaction.senderAccountId, 'account ID'),
        }
  },
  'near-wait-until': (status: NearWaitUntil | undefined) => {
    if (status === undefined) return {}
    if (!WAIT_UNTIL.includes(status)) throw new ErpcConfigError('NEAR wait status is invalid')
    return { wait_until: status }
  },
}

const request = <TResult>(
  transport: JsonRpcTransport,
  method: string,
  params: unknown,
  decode: (value: NearJsonValue) => TResult,
): PendingRpcRequest<TResult> => new PendingRpcRequest((options: RpcSendOptions = {}) =>
  transport.request<NearJsonValue>(method, params as never, options).then(decode),
)

export const createNearClient = (transport: JsonRpcTransport): ErpcNearClient => ({
  rpc: {
    endpoint: transport.endpoint,
    request: (method, params = []) => request(transport, method, params, (value) => value),
    raw: (method, params = []) => request(transport, method, params, (value) => value),
    batch: (calls) =>
      new PendingRpcBatchRequest((options) =>
        transport.batch<readonly NearJsonValue[]>(calls, options)),
    ...createServiceMethods<NearExtendedMethods>(
      NEAR_EXTENDED_CALLS,
      ({ wire, result }, params) =>
        request(transport, wire, params, (value) => checkedResult(result, value)),
      SELECTORS,
    ),
    status: () => request(transport, 'status', [], decodeStatus),
    block: (reference) => request(transport, 'block', selector(reference), decodeBlock),
    viewAccount: (accountId, reference) => {
      if (typeof accountId !== 'string' || accountId.length === 0) throw new ErpcConfigError('NEAR account ID is invalid')
      return request(transport, 'query', {
        request_type: 'view_account',
        account_id: accountId,
        ...selector(reference),
      }, decodeAccount)
    },
  },
})
