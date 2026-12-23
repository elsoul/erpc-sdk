import { MONAD_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'

export const MONAD_RPC_METHODS = /* @__PURE__ */ listMethods(MONAD_DOCUMENTED_METHODS)

export interface MonadRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

export type MonadRpcClient = DocumentedRpcClient<
  (typeof MONAD_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type MonadReadRpcClient = Pick<
  MonadRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface ErpcMonadClient {
  readonly rpc: MonadRpcClient
}

export const createMonadClient = (
  transport: JsonRpcTransport,
): ErpcMonadClient => ({
  rpc: createDocumentedRpc(transport, MONAD_DOCUMENTED_METHODS),
})
