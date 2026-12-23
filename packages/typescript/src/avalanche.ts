import {
  connectHttp,
  connectWebSocket,
  resolveChainConfig,
  type ChainClientConfig,
  type ConnectionSettings,
} from './connect'
import {
  DEFAULT_AVALANCHE_ENDPOINT,
  endpointWithPath,
  type ResolvedRpcEndpointConfig,
  type RpcEndpointConfig,
} from './endpoints'
import type { AVALANCHE_EXTRA_RPC_METHODS } from './generated/documented_rpc_methods'
import { createAvalancheClient, type AvalancheClient } from './rpc/avalanche'
import type { ExtendedEthereumRpc, TypedEthereumRpc } from './rpc/ethereum'
import { EthereumSubscriptions } from './subscriptions'

export interface ErpcAvalancheClient extends AvalancheClient {
  readonly rpc: ExtendedEthereumRpc<typeof AVALANCHE_EXTRA_RPC_METHODS>
  readonly subscriptions: EthereumSubscriptions
}

export interface TypedErpcAvalancheClient extends Omit<ErpcAvalancheClient, 'rpc'> {
  readonly rpc: TypedEthereumRpc<typeof AVALANCHE_EXTRA_RPC_METHODS>
}

export interface ErpcAvalancheClientConfig extends ChainClientConfig {
  readonly avalancheCRpc?: RpcEndpointConfig
  readonly avalancheEndpoint?: string
}

/** `direct` is a C-Chain endpoint. The other chains and the indexes are asked of ERPC. */
export const connectAvalanche = (
  settings: ConnectionSettings,
  direct: ResolvedRpcEndpointConfig | undefined,
  hosted: URL,
) => {
  const erpc = (namespace: string, path: string) =>
    connectHttp(settings, namespace, undefined, endpointWithPath(hosted, path))
  const http = connectHttp(
    settings,
    'avalanche.rpc',
    direct,
    endpointWithPath(hosted, '/ava'),
    direct === undefined ? { evmPath: '/ext/bc/C/rpc' } : {},
  )
  const client: ErpcAvalancheClient = {
    ...createAvalancheClient(http, {
      cChainBlocks: erpc('avalanche.index.cChainBlocks', '/ava/ext/index/C/block'),
      pChainBlocks: erpc('avalanche.index.pChainBlocks', '/ava/ext/index/P/block'),
      xChainBlocks: erpc('avalanche.index.xChainBlocks', '/ava/ext/index/X/block'),
      xChainTransactions: erpc('avalanche.index.xChainTransactions', '/ava/ext/index/X/tx'),
    }, erpc('avalanche.native', '/ava')),
    subscriptions: new EthereumSubscriptions(
      connectWebSocket(settings, 'avalanche.subscriptions', direct, hosted, { path: '/ava-ws' }),
    ),
  }
  return { client, http }
}

/**
 * Creates the `avalanche` part of `createTypedErpcClient` alone. A bundler then leaves
 * the code of the other chains out of the program.
 */
export const createErpcAvalancheClient = (
  config: ErpcAvalancheClientConfig,
): TypedErpcAvalancheClient => {
  const { direct, hosted, settings } = resolveChainConfig(
    config,
    ['avalancheCRpc', config.avalancheCRpc],
    ['avalancheEndpoint', config.avalancheEndpoint ?? DEFAULT_AVALANCHE_ENDPOINT],
  )
  return connectAvalanche(settings, direct, hosted).client as TypedErpcAvalancheClient
}
