import { ARBITRUM_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'

export const ARBITRUM_RPC_METHODS = /* @__PURE__ */ listMethods(ARBITRUM_DOCUMENTED_METHODS)

export interface ArbitrumRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

export type ArbitrumRpcClient = DocumentedRpcClient<
  (typeof ARBITRUM_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type ArbitrumReadRpcClient = Pick<
  ArbitrumRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface ErpcArbitrumClient {
  readonly rpc: ArbitrumRpcClient
}

export const createArbitrumClient = (
  transport: JsonRpcTransport,
): ErpcArbitrumClient => ({
  rpc: createDocumentedRpc(transport, ARBITRUM_DOCUMENTED_METHODS),
})
