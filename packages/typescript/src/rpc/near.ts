import { ErpcConfigError } from '../errors'
import {
  NEAR_DOCUMENTED_METHODS,
  NEAR_EXTENDED_CALLS,
  type NearExtendedMethods,
} from '../generated/documented_rpc_methods'
import { UINT64_MAX } from '../shared/encoding'
import { isRecord } from '../shared/values'
import {
  PendingRpcBatchRequest,
  PendingRpcRequest,
  type JsonRpcTransport,
} from './client'
import { listMethods } from './documented'
import {
  decodeAccount,
  decodeBlock,
  decodeStatus,
  type NearAccountView,
  type NearBlockView,
  type NearJsonValue,
  type NearStatus,
} from './near_results'
import { checkedResult, createServiceMethods, type ServiceSelectors } from './service'
import type { JsonRpcParams, RpcBatchCall, RpcSendOptions } from './types'

export {
  NearJsonNumber,
  type NearAccountView,
  type NearBlockHeader,
  type NearBlockView,
  type NearJsonPrimitive,
  type NearJsonValue,
  type NearNodeVersion,
  type NearStatus,
  type NearSyncInfo,
} from './near_results'

export const NEAR_RPC_METHODS = /* @__PURE__ */ listMethods(NEAR_DOCUMENTED_METHODS)

/** The wire name of a documented NEAR method. */
export type NearRpcMethod = (typeof NEAR_DOCUMENTED_METHODS)[number]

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

const selector = (reference: NearBlockReference): Record<string, string | bigint> => {
  if (!isRecord(reference)) throw new ErpcConfigError('NEAR block reference is invalid')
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
    if (typeof blockId === 'bigint' && blockId >= 0n && blockId <= UINT64_MAX) return { block_id: blockId }
  }
  throw new ErpcConfigError('NEAR block reference is invalid')
}

const blockIdParameter = (blockId: unknown): string | bigint => {
  if (typeof blockId === 'string') return blockId
  if (typeof blockId === 'bigint' && blockId >= 0n && blockId <= UINT64_MAX) return blockId
  throw new ErpcConfigError('NEAR block ID is invalid')
}

const textParameter = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.length === 0) throw new ErpcConfigError(`NEAR ${label} is invalid`)
  return value
}

const u64Parameter = (value: unknown, label: string): number | bigint => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  if (typeof value === 'bigint' && value >= 0n && value <= UINT64_MAX) return value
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
): PendingRpcRequest<TResult> => new PendingRpcRequest(
  (options: RpcSendOptions = {}) =>
    transport.request<NearJsonValue>(method, params as never, options).then(decode),
  method,
)

export const createNearClient = (transport: JsonRpcTransport): ErpcNearClient => ({
  rpc: {
    endpoint: transport.endpoint,
    request: (method, params = []) => request(transport, method, params, (value) => value),
    raw: (method, params = []) => request(transport, method, params, (value) => value),
    batch: (calls) =>
      new PendingRpcBatchRequest(
        (options) => transport.batch<readonly NearJsonValue[]>(calls, options),
        calls,
      ),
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
