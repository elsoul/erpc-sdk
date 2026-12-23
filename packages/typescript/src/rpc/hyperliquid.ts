import { HYPERLIQUID_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import type { JsonRpcTransport } from './client'
import {
  createDocumentedRpc,
  listMethods,
  type DocumentedRpcClient,
} from './documented'

export const HYPERLIQUID_RPC_METHODS = /* @__PURE__ */ listMethods(HYPERLIQUID_DOCUMENTED_METHODS)

export interface HyperliquidRpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
}

export type HyperliquidRpcClient = DocumentedRpcClient<
  (typeof HYPERLIQUID_DOCUMENTED_METHODS)[number]
>

/** The three reads every release has offered. */
export type HyperliquidReadRpcClient = Pick<
  HyperliquidRpcClient,
  'endpoint' | 'eth_chainId' | 'eth_getBalance' | 'eth_call'
>

export interface ErpcHyperliquidClient {
  readonly rpc: HyperliquidRpcClient
}

export const createHyperliquidClient = (
  transport: JsonRpcTransport,
): ErpcHyperliquidClient => ({
  rpc: createDocumentedRpc(transport, HYPERLIQUID_DOCUMENTED_METHODS),
})
