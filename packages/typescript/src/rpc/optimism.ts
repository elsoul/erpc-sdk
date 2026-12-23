import { OPTIMISM_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'

export const OPTIMISM_RPC_METHODS = /* @__PURE__ */ listMethods(OPTIMISM_DOCUMENTED_METHODS)

export interface OptimismRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

export type OptimismRpcClient = DocumentedRpcClient<
  (typeof OPTIMISM_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type OptimismReadRpcClient = Pick<
  OptimismRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface ErpcOptimismClient {
  readonly rpc: OptimismRpcClient
}

export const createOptimismClient = (
  transport: JsonRpcTransport,
): ErpcOptimismClient => ({
  rpc: createDocumentedRpc(transport, OPTIMISM_DOCUMENTED_METHODS),
})
