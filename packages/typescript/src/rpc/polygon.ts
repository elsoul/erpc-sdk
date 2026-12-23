import { POLYGON_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'

export const POLYGON_RPC_METHODS = /* @__PURE__ */ listMethods(POLYGON_DOCUMENTED_METHODS)

export interface PolygonRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

export type PolygonRpcClient = DocumentedRpcClient<
  (typeof POLYGON_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type PolygonReadRpcClient = Pick<
  PolygonRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface ErpcPolygonClient {
  readonly rpc: PolygonRpcClient
}

export const createPolygonClient = (
  transport: JsonRpcTransport,
): ErpcPolygonClient => ({
  rpc: createDocumentedRpc(transport, POLYGON_DOCUMENTED_METHODS),
})
