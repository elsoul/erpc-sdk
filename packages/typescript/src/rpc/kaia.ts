import { KAIA_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'

export const KAIA_RPC_METHODS = /* @__PURE__ */ listMethods(KAIA_DOCUMENTED_METHODS)

export interface KaiaRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

export type KaiaRpcClient = DocumentedRpcClient<
  (typeof KAIA_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type KaiaReadRpcClient = Pick<
  KaiaRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface ErpcKaiaClient {
  readonly rpc: KaiaRpcClient
}

export const createKaiaClient = (
  transport: JsonRpcTransport,
): ErpcKaiaClient => ({
  rpc: createDocumentedRpc(transport, KAIA_DOCUMENTED_METHODS),
})
