import { BASE_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { EthereumSubscriptions } from '../subscriptions'
import type { JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'

export const BASE_RPC_METHODS = /* @__PURE__ */ listMethods(BASE_DOCUMENTED_METHODS)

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
}

/** `client.base`. Kept apart from `ErpcBaseClient`, which callers may build. */
export interface ErpcBaseNamespace extends ErpcBaseClient {
  readonly subscriptions: EthereumSubscriptions
}

export const createBaseClient = (
  transport: JsonRpcTransport,
  subscriptions: EthereumSubscriptions,
): ErpcBaseNamespace => ({
  // Base has always returned its results unchecked.
  rpc: createDocumentedRpc(transport, BASE_DOCUMENTED_METHODS, false),
  subscriptions,
})
