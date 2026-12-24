import {
  connectHttp,
  connectWebSocket,
  resolveChainConfig,
  withClose,
  type ChainClientConfig,
  type ConnectionSettings,
} from './client/transports'
import { DEFAULT_ENDPOINT } from './config/defaults'
import {
  endpointWithPath,
  type ResolvedRpcEndpointConfig,
  type RpcEndpointConfig,
} from './config/endpoints'
import type { ETHEREUM_EXTRA_RPC_METHODS } from './generated/documented_rpc_methods'
import {
  createEthereumClient,
  type EthereumClient,
  type ExtendedEthereumRpc,
  type TypedEthereumRpc,
} from './rpc/ethereum'
import { EthereumSubscriptions } from './subscriptions'

export interface ErpcEthereumClient extends EthereumClient {
  readonly rpc: ExtendedEthereumRpc<typeof ETHEREUM_EXTRA_RPC_METHODS>
  readonly subscriptions: EthereumSubscriptions
}

export type TypedErpcEthereumClient = Omit<ErpcEthereumClient, 'rpc'> & {
  readonly rpc: TypedEthereumRpc<typeof ETHEREUM_EXTRA_RPC_METHODS>
}

export interface ErpcEthereumClientConfig extends ChainClientConfig {
  readonly endpoint?: string
  readonly ethereumRpc?: RpcEndpointConfig
}

export const connectEthereum = (
  settings: ConnectionSettings,
  direct: ResolvedRpcEndpointConfig | undefined,
  hosted: URL,
) => {
  const http = connectHttp(
    settings,
    'ethereum.rpc',
    direct,
    endpointWithPath(hosted, '/eth'),
  )
  const client: ErpcEthereumClient = {
    ...createEthereumClient<typeof ETHEREUM_EXTRA_RPC_METHODS>(http),
    subscriptions: new EthereumSubscriptions(
      connectWebSocket(settings, 'ethereum.subscriptions', direct, hosted, { path: '/eth' }),
    ),
  }
  return { client, http }
}

/**
 * Creates the `ethereum` part of `createTypedErpcClient` alone. A bundler then leaves
 * the code of the other chains out of the program. `close` ends the WebSocket connection.
 */
export const createErpcEthereumClient = (
  config: ErpcEthereumClientConfig,
): TypedErpcEthereumClient & { close(): void } => {
  const { direct, hosted, settings } = resolveChainConfig(
    config,
    'ethereumRpc',
    'endpoint',
    DEFAULT_ENDPOINT,
  )
  return withClose(connectEthereum(settings, direct, hosted).client as TypedErpcEthereumClient)
}
