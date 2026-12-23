import { SONEIUM_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'

export const SONEIUM_RPC_METHODS = /* @__PURE__ */ listMethods(SONEIUM_DOCUMENTED_METHODS)

export interface SoneiumRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

export type SoneiumRpcClient = DocumentedRpcClient<
  (typeof SONEIUM_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type SoneiumReadRpcClient = Pick<
  SoneiumRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface ErpcSoneiumClient {
  readonly rpc: SoneiumRpcClient
}

export const createSoneiumClient = (
  transport: JsonRpcTransport,
): ErpcSoneiumClient => ({
  rpc: createDocumentedRpc(transport, SONEIUM_DOCUMENTED_METHODS),
})
