import { BSC_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'

export const BSC_RPC_METHODS = /* @__PURE__ */ listMethods(BSC_DOCUMENTED_METHODS)

export interface BscRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

export type BscRpcClient = DocumentedRpcClient<
  (typeof BSC_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type BscReadRpcClient = Pick<
  BscRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface ErpcBscClient {
  readonly rpc: BscRpcClient
}

export const createBscClient = (
  transport: JsonRpcTransport,
): ErpcBscClient => ({
  rpc: createDocumentedRpc(transport, BSC_DOCUMENTED_METHODS),
})
