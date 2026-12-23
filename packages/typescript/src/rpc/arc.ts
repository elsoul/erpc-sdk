import { ARC_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'

export const ARC_RPC_METHODS = /* @__PURE__ */ listMethods(ARC_DOCUMENTED_METHODS)

export interface ArcRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

export type ArcRpcClient = DocumentedRpcClient<
  (typeof ARC_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type ArcReadRpcClient = Pick<
  ArcRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface ErpcArcClient {
  readonly rpc: ArcRpcClient
}

export const createArcClient = (
  transport: JsonRpcTransport,
): ErpcArcClient => ({
  rpc: createDocumentedRpc(transport, ARC_DOCUMENTED_METHODS),
})
