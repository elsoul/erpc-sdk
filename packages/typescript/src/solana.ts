import {
  connectHttp,
  connectWebSocket,
  resolveChainConfig,
  type ChainClientConfig,
  type ConnectionSettings,
} from './client/transports'
import { DEFAULT_ENDPOINT } from './config/defaults'
import type { ResolvedRpcEndpointConfig, RpcEndpointConfig } from './config/endpoints'
import {
  createSolanaClient,
  type SolanaClient,
  type TypedSolanaRpc,
} from './rpc/solana'
import { SolanaSubscriptions } from './subscriptions'

export interface ErpcSolanaClient extends SolanaClient {
  readonly subscriptions: SolanaSubscriptions
}

export type TypedErpcSolanaClient = Omit<ErpcSolanaClient, 'rpc'> & {
  readonly rpc: TypedSolanaRpc
}

export interface ErpcSolanaClientConfig extends ChainClientConfig {
  readonly endpoint?: string
  readonly solanaRpc?: RpcEndpointConfig
}

export const connectSolana = (
  settings: ConnectionSettings,
  direct: ResolvedRpcEndpointConfig | undefined,
  hosted: URL,
): ErpcSolanaClient => ({
  ...createSolanaClient(connectHttp(settings, 'solana.rpc', direct, hosted)),
  subscriptions: new SolanaSubscriptions(
    connectWebSocket(settings, 'solana.subscriptions', direct, hosted),
  ),
})

/**
 * Creates the `solana` part of `createTypedErpcClient` alone. A bundler then leaves
 * the code of the other chains out of the program.
 */
export const createErpcSolanaClient = (
  config: ErpcSolanaClientConfig,
): TypedErpcSolanaClient => {
  const { direct, hosted, settings } = resolveChainConfig(
    config,
    ['solanaRpc', config.solanaRpc],
    ['endpoint', config.endpoint ?? DEFAULT_ENDPOINT],
  )
  return connectSolana(settings, direct, hosted) as TypedErpcSolanaClient
}
