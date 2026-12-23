import { ErpcConfigError, ErpcInvalidResponseError } from '../errors'
import {
  TRON_DOCUMENTED_METHODS,
  TRON_WALLET_CALLS,
  TRON_WALLET_SOLIDITY_CALLS,
  type TronWalletMethods,
  type TronWalletSolidityMethods,
} from '../generated/documented_rpc_methods'
import { PendingRpcRequest, type JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'
import { createServiceMethods, type ServiceCalls } from './service'
import type { RpcSendOptions } from './types'

export const TRON_RPC_METHODS = /* @__PURE__ */ listMethods(TRON_DOCUMENTED_METHODS)

export interface TronRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

/** A TRON HTTP API. `/wallet/...` and `/walletsolidity/...` are added to `httpUrl`. */
export interface TronHttpEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

/** A JSON number of the TRON HTTP API with every digit the node sent. */
export class TronJsonNumber {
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

export type TronJsonValue =
  | boolean
  | null
  | string
  | TronJsonNumber
  | readonly TronJsonValue[]
  | { readonly [key: string]: TronJsonValue }

/** The JSON body of a wallet call. Use a `bigint` for an integer above 2^53. */
export type TronRequestBody = Readonly<Record<string, unknown>>

export type TronRpcClient = DocumentedRpcClient<
  (typeof TRON_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type TronReadRpcClient = Pick<
  TronRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface TronWalletClient extends TronWalletMethods {
  readonly endpoint: string
}

export interface TronWalletSolidityClient extends TronWalletSolidityMethods {
  readonly endpoint: string
}

export interface ErpcTronClient { readonly rpc: TronRpcClient }

/** `client.tron`. Kept apart from `ErpcTronClient`, which callers may build. */
export interface ErpcTronNamespace extends ErpcTronClient {
  /** The node's `/wallet` HTTP API: the latest state, and broadcasting. */
  readonly wallet: TronWalletClient
  /** The node's `/walletsolidity` HTTP API: solidified state only. */
  readonly walletSolidity: TronWalletSolidityClient
}

export interface TronHttpApi {
  readonly endpoint: string
  /** Posts one body to a path of the node. An answer with an `Error` or `code` is returned as is. */
  post(path: string, body: TronRequestBody, options?: RpcSendOptions): Promise<TronJsonValue>
}

const wallet = <TMethods>(
  http: TronHttpApi,
  calls: ServiceCalls<TMethods>,
): TMethods & { readonly endpoint: string } => ({
  endpoint: http.endpoint,
  ...createServiceMethods<TMethods>(calls, ({ wire }, body) => {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new ErpcConfigError('A TRON wallet call takes one JSON object')
    }
    return new PendingRpcRequest((options) =>
      http.post(wire, body as TronRequestBody, options))
  }),
})

export const createTronClient = (
  transport: JsonRpcTransport,
  http: TronHttpApi,
): ErpcTronNamespace => ({
  rpc: createDocumentedRpc(transport, TRON_DOCUMENTED_METHODS),
  wallet: wallet<TronWalletMethods>(http, TRON_WALLET_CALLS),
  walletSolidity: wallet<TronWalletSolidityMethods>(http, TRON_WALLET_SOLIDITY_CALLS),
})
