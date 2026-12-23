import { ROBINHOOD_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'

export const ROBINHOOD_RPC_METHODS = /* @__PURE__ */ listMethods(ROBINHOOD_DOCUMENTED_METHODS)

export interface RobinhoodRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

export type RobinhoodRpcClient = DocumentedRpcClient<
  (typeof ROBINHOOD_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type RobinhoodReadRpcClient = Pick<
  RobinhoodRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface ErpcRobinhoodClient {
  readonly rpc: RobinhoodRpcClient
}

export const createRobinhoodClient = (
  transport: JsonRpcTransport,
): ErpcRobinhoodClient => ({
  rpc: createDocumentedRpc(transport, ROBINHOOD_DOCUMENTED_METHODS),
})
