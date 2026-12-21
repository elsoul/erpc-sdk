import { BASE_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { EthereumSubscriptions } from '../subscriptions'
import type { JsonRpcTransport } from './client'
import { createDocumentedRpc, type DocumentedRpcClient } from './documented'

export const BASE_RPC_METHODS: readonly string[] = Object.freeze([
  ...BASE_DOCUMENTED_METHODS,
])

export type BaseRpcClient = DocumentedRpcClient<
  (typeof BASE_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type BaseReadRpcClient = Pick<
  BaseRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface ErpcBaseClient {
  readonly rpc: BaseRpcClient
  readonly subscriptions: EthereumSubscriptions
}

export const createBaseClient = (
  transport: JsonRpcTransport,
  subscriptions: EthereumSubscriptions,
): ErpcBaseClient => ({
  // Base has always returned its results unchecked.
  rpc: createDocumentedRpc(transport, BASE_DOCUMENTED_METHODS, false),
  subscriptions,
})
