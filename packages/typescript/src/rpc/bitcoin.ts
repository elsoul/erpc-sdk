import {
  BITCOIN_DOCUMENTED_METHODS,
  BITCOIN_EXTENDED_CALLS,
  type BitcoinExtendedMethods,
} from '../generated/documented_rpc_methods'
import { PendingRpcBatchRequest, PendingRpcRequest } from './client'
import {
  asBitcoinBlockCount,
  asBitcoinString,
  BitcoinJsonNumber,
  type BitcoinJsonValue,
} from './bitcoin_codec'
import { checkedResult, createServiceMethods } from './service'
import type {
  JsonRpcParams,
  RpcBatchCall,
  RpcSendOptions,
  RpcTransportOptions,
} from './types'
import { ErpcInvalidResponseError } from '../errors'

export { BITCOIN_RPC_METHODS, BitcoinJsonNumber } from './bitcoin_codec'
export type { BitcoinJsonValue } from './bitcoin_codec'

export interface BitcoinRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

export interface BitcoinRpcTransport {
  readonly endpoint: string

  request<TResult extends BitcoinJsonValue>(
    method: string,
    params?: JsonRpcParams,
    options?: RpcSendOptions,
  ): Promise<TResult>

  batch(
    calls: readonly RpcBatchCall[],
    options?: RpcTransportOptions,
  ): Promise<readonly BitcoinJsonValue[]>
}

/** The wire name of a documented Bitcoin method. */
export type BitcoinRpcMethod = (typeof BITCOIN_DOCUMENTED_METHODS)[number]

export interface BitcoinRpcClient extends BitcoinExtendedMethods {
  readonly endpoint: string
  /** Calls a documented method by its wire name. */
  request(
    method: BitcoinRpcMethod,
    params?: readonly unknown[],
  ): PendingRpcRequest<BitcoinJsonValue>
  /** Calls any method the endpoint accepts. */
  raw(
    method: string,
    params?: JsonRpcParams,
  ): PendingRpcRequest<BitcoinJsonValue>
  /** Sends up to 100 calls in one request; results come back in call order. */
  batch(
    calls: readonly RpcBatchCall[],
  ): PendingRpcBatchRequest<readonly BitcoinJsonValue[]>
  estimateSmartFee(
    ...params: readonly [confTarget?: number, estimateMode?: string]
  ): PendingRpcRequest<BitcoinJsonValue>
  getBestBlockHash(): PendingRpcRequest<string>
  getBlock(
    blockHash: string,
    verbosity?: boolean | number,
  ): PendingRpcRequest<BitcoinJsonValue>
  getBlockchainInfo(): PendingRpcRequest<BitcoinJsonValue>
  getBlockCount(): PendingRpcRequest<bigint>
  getBlockHash(height: number | bigint): PendingRpcRequest<string>
  getBlockHeader(
    blockHash: string,
    verbose?: boolean,
  ): PendingRpcRequest<BitcoinJsonValue>
  getMempoolInfo(): PendingRpcRequest<BitcoinJsonValue>
  getNetworkInfo(): PendingRpcRequest<BitcoinJsonValue>
  getRawMempool(
    verbose?: boolean,
  ): PendingRpcRequest<BitcoinJsonValue>
  getRawTransaction(
    transactionId: string,
    verbose?: boolean | number,
    blockHash?: string,
  ): PendingRpcRequest<BitcoinJsonValue>
  getTxOut(
    transactionId: string,
    outputIndex: number,
    includeMempool?: boolean,
  ): PendingRpcRequest<BitcoinJsonValue | null>
}

export interface ErpcBitcoinClient {
  readonly rpc: BitcoinRpcClient
}

const project = <TResult>(
  transport: BitcoinRpcTransport,
  method: string,
  params: JsonRpcParams,
  transform: (value: BitcoinJsonValue) => TResult = (value) => value as TResult,
): PendingRpcRequest<TResult> =>
  new PendingRpcRequest(
    (options) => transport.request<BitcoinJsonValue>(method, params, options).then(transform),
    method,
  )

const asNullableObject = (value: BitcoinJsonValue): BitcoinJsonValue | null => {
  if (value === null) return null
  if (
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value instanceof BitcoinJsonNumber
  ) {
    throw new ErpcInvalidResponseError()
  }
  return value
}

export const createBitcoinClient = (
  transport: BitcoinRpcTransport,
): ErpcBitcoinClient => ({
  rpc: {
    endpoint: transport.endpoint,
    request: (method, params = []) => project(transport, method, params),
    raw: (method, params = []) => project(transport, method, params),
    batch: (calls) =>
      new PendingRpcBatchRequest((options) => transport.batch(calls, options), calls),
    ...createServiceMethods<BitcoinExtendedMethods>(
      BITCOIN_EXTENDED_CALLS,
      ({ wire, result }, params) =>
        project<unknown>(transport, wire, params, (value) =>
          result === 'integer'
            ? asBitcoinBlockCount(value)
            : checkedResult(result, value)),
    ),
    estimateSmartFee: (...params) =>
      project(transport, 'estimatesmartfee', params),
    getBestBlockHash: () =>
      project(transport, 'getbestblockhash', [], asBitcoinString),
    getBlock: (blockHash, verbosity) =>
      project(transport, 'getblock', [
        blockHash,
        ...(verbosity === undefined ? [] : [verbosity]),
      ]),
    getBlockchainInfo: () =>
      project(transport, 'getblockchaininfo', []),
    getBlockCount: () =>
      project(transport, 'getblockcount', [], asBitcoinBlockCount),
    getBlockHash: (height) =>
      project(transport, 'getblockhash', [height], asBitcoinString),
    getBlockHeader: (blockHash, verbose) =>
      project(transport, 'getblockheader', [
        blockHash,
        ...(verbose === undefined ? [] : [verbose]),
      ]),
    getMempoolInfo: () =>
      project(transport, 'getmempoolinfo', []),
    getNetworkInfo: () =>
      project(transport, 'getnetworkinfo', []),
    getRawMempool: (verbose) =>
      project(transport, 'getrawmempool', [
        ...(verbose === undefined ? [] : [verbose]),
      ]),
    getRawTransaction: (transactionId, verbose, blockHash) =>
      project(transport, 'getrawtransaction', [
        transactionId,
        ...(verbose === undefined ? [] : [verbose]),
        ...(blockHash === undefined ? [] : [blockHash]),
      ]),
    getTxOut: (transactionId, outputIndex, includeMempool) =>
      project(
        transport,
        'gettxout',
        [
          transactionId,
          outputIndex,
          ...(includeMempool === undefined ? [] : [includeMempool]),
        ],
        asNullableObject,
      ),
  },
})
