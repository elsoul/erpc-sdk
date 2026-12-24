import {
  connectHttp,
  connectWebSocket,
  resolveChainConfig,
  withClose,
  type ChainClientConfig,
  type ConnectionSettings,
} from './client/transports'
import { DEFAULT_AVALANCHE_ENDPOINT } from './config/defaults'
import {
  endpointWithPath,
  type ResolvedRpcEndpointConfig,
  type RpcEndpointConfig,
} from './config/endpoints'
import type { AVALANCHE_EXTRA_RPC_METHODS } from './generated/documented_rpc_methods'
import {
  createAvalancheClient,
  type AvalancheAvaxSchema,
  type AvalancheClient,
  type AvalancheIndexClient,
  type AvalancheIndexSchema,
  type AvalancheInfoSchema,
  type AvalanchePChainSchema,
  type AvalancheProposerVmSchema,
  type AvalancheXChainSchema,
} from './rpc/avalanche'
import type {
  AvalancheAvaxResults,
  AvalancheIndexResults,
  AvalancheInfoResults,
  AvalanchePChainResults,
  AvalancheProposerVmResults,
  AvalancheXChainResults,
} from './rpc/avalanche_results'
import type { RpcNamespace } from './rpc/client'
import type { ExtendedEthereumRpc, TypedEthereumRpc } from './rpc/ethereum'
import type { WithResults } from './rpc/types'
import { EthereumSubscriptions } from './subscriptions'

export interface ErpcAvalancheClient extends AvalancheClient {
  readonly rpc: ExtendedEthereumRpc<typeof AVALANCHE_EXTRA_RPC_METHODS>
  readonly subscriptions: EthereumSubscriptions
}

export type TypedErpcAvalancheClient = Pick<ErpcAvalancheClient, 'subscriptions'> & {
  readonly avax: RpcNamespace<WithResults<AvalancheAvaxSchema, AvalancheAvaxResults>>
  readonly index: Readonly<Record<
    keyof AvalancheIndexClient,
    RpcNamespace<WithResults<AvalancheIndexSchema, AvalancheIndexResults>>
  >>
  readonly info: RpcNamespace<WithResults<AvalancheInfoSchema, AvalancheInfoResults>>
  readonly pChain: RpcNamespace<WithResults<AvalanchePChainSchema, AvalanchePChainResults>>
  readonly proposerVm: RpcNamespace<
    WithResults<AvalancheProposerVmSchema, AvalancheProposerVmResults>
  >
  readonly rpc: TypedEthereumRpc<typeof AVALANCHE_EXTRA_RPC_METHODS>
  readonly xChain: RpcNamespace<WithResults<AvalancheXChainSchema, AvalancheXChainResults>>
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
 * the code of the other chains out of the program. `close` ends the WebSocket connection.
 */
export const createErpcAvalancheClient = (
  config: ErpcAvalancheClientConfig,
): TypedErpcAvalancheClient & { close(): void } => {
  const { direct, hosted, settings } = resolveChainConfig(
    config,
    'avalancheCRpc',
    'avalancheEndpoint',
    DEFAULT_AVALANCHE_ENDPOINT,
  )
  return withClose(connectAvalanche(settings, direct, hosted).client as TypedErpcAvalancheClient)
}
