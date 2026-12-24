import {
  ARBITRUM_BATCH_LIMIT,
  ARC_BATCH_LIMIT,
  BASE_BATCH_LIMIT,
  BSC_BATCH_LIMIT,
  HYPERLIQUID_BATCH_LIMIT,
  KAIA_BATCH_LIMIT,
  MONAD_BATCH_LIMIT,
  OPTIMISM_BATCH_LIMIT,
  POLYGON_BATCH_LIMIT,
  ROBINHOOD_BATCH_LIMIT,
  SONEIUM_BATCH_LIMIT,
  TRON_BATCH_LIMIT,
} from '../generated/documented_rpc_methods'
import { AccountClient } from '../account'
import {
  connectAvalanche,
  type ErpcAvalancheClient,
  type TypedErpcAvalancheClient,
} from '../avalanche'
import {
  resolveConfig,
  type ErpcClientConfig,
  type ResolvedArbitrumRpcEndpointConfig,
} from '../config'
import { connectHttp, connectWebSocket, httpTarget } from './transports'
import {
  connectEthereum,
  type ErpcEthereumClient,
  type TypedErpcEthereumClient,
} from '../ethereum'
import { createBaseClient, type ErpcBaseNamespace } from '../rpc/base'
import { createArbitrumClient, type ErpcArbitrumClient } from '../rpc/arbitrum'
import { createBitcoinClient, type ErpcBitcoinClient } from '../rpc/bitcoin'
import { createBscClient, type ErpcBscClient } from '../rpc/bsc'
import { createArcClient, type ErpcArcClient } from '../rpc/arc'
import {
  createHyperliquidClient,
  type ErpcHyperliquidClient,
} from '../rpc/hyperliquid'
import { createKaiaClient, type ErpcKaiaClient } from '../rpc/kaia'
import { createMonadClient, type ErpcMonadClient } from '../rpc/monad'
import {
  createOptimismClient,
  type ErpcOptimismClient,
} from '../rpc/optimism'
import {
  createPolygonClient,
  type ErpcPolygonClient,
} from '../rpc/polygon'
import {
  createSoneiumClient,
  type ErpcSoneiumClient,
} from '../rpc/soneium'
import {
  createRobinhoodClient,
  type ErpcRobinhoodClient,
} from '../rpc/robinhood'
import { createNearClient, type ErpcNearClient } from '../rpc/near'
import { createSuiClient, type ErpcSuiClient } from '../rpc/sui'
import { createTronClient, type ErpcTronNamespace } from '../rpc/tron'
import {
  connectSolana,
  type ErpcSolanaClient,
  type TypedErpcSolanaClient,
} from '../solana'
import { EthereumSubscriptions } from '../subscriptions'
import { createSwapClient, type SwapClient } from '../swap'
import { BitcoinHttpTransport } from '../transport/bitcoin_http'
import { HttpJsonRpcTransport } from '../transport/http'
import { NearHttpTransport } from '../transport/near_http'
import { SuiGrpcWebTransport } from '../transport/sui-grpc-web'
import { TronHttpTransport } from '../transport/tron_http'
import { RestTransport } from '../transport/rest'
import { UsageClient } from '../usage'

export interface ErpcClient {
  readonly account: AccountClient
  readonly avalanche: ErpcAvalancheClient
  readonly arbitrum: ErpcArbitrumClient
  readonly base: ErpcBaseNamespace
  readonly bitcoin: ErpcBitcoinClient
  readonly bsc: ErpcBscClient
  readonly arc: ErpcArcClient
  readonly kaia: ErpcKaiaClient
  readonly ethereum: ErpcEthereumClient
  readonly optimism: ErpcOptimismClient
  readonly polygon: ErpcPolygonClient
  readonly monad: ErpcMonadClient
  readonly soneium: ErpcSoneiumClient
  readonly hyperliquid: ErpcHyperliquidClient
  readonly robinhood: ErpcRobinhoodClient
  readonly near: ErpcNearClient
  readonly sui: ErpcSuiClient
  readonly tron: ErpcTronNamespace
  readonly solana: ErpcSolanaClient
  readonly swap: SwapClient
  readonly usage: UsageClient
  /**
   * Ends the WebSocket connections and every subscription. HTTP calls still work after it. So
   * does a new subscription, which opens a new connection that needs another `close`.
   */
  close(): void
}

/**
 * An `ErpcClient` whose Solana, Ethereum and Avalanche results name their
 * documented fields. `ErpcClient` types most of them as `JsonValue`. Create it with
 * `createTypedErpcClient(config)`.
 */
export interface TypedErpcClient
  extends Omit<ErpcClient, 'avalanche' | 'ethereum' | 'solana'> {
  readonly avalanche: TypedErpcAvalancheClient
  readonly ethereum: TypedErpcEthereumClient
  readonly solana: TypedErpcSolanaClient
}

/** Creates the same client as `createErpcClient`, with the results of `TypedErpcClient`. */
export const createTypedErpcClient = (
  config: ErpcClientConfig,
): TypedErpcClient => createErpcClient(config) as TypedErpcClient

export const createErpcClient = (config: ErpcClientConfig): ErpcClient => {
  // A JavaScript program may pass no settings.
  const resolved = resolveConfig(config ?? {})

  const documentedHttp = (
    chain: string,
    direct: ResolvedArbitrumRpcEndpointConfig | undefined,
    hosted: URL,
    maxBatchSize: number,
  ) => {
    const target = httpTarget(resolved, `${chain}.rpc`, direct, hosted)
    return new HttpJsonRpcTransport(
      'unavailableNamespace' in target
        ? { ...target, diagnosticEndpoint: '' }
        : { ...target, maxBatchSize, strictResponse: true },
    )
  }

  const solana = connectSolana(resolved, resolved.solanaRpc, resolved.endpoint)
  const { client: ethereum, http: ethereumHttp } = connectEthereum(
    resolved,
    resolved.ethereumRpc,
    resolved.endpoint,
  )
  const { client: avalanche, http: avalancheHttp } = connectAvalanche(
    resolved,
    resolved.avalancheCRpc,
    resolved.avalancheEndpoint,
  )
  const base = createBaseClient(
    connectHttp(resolved, 'base', resolved.baseRpc, resolved.baseEndpoint, {
      maxBatchSize: BASE_BATCH_LIMIT,
    }),
    new EthereumSubscriptions(
      connectWebSocket(
        resolved,
        'base.subscriptions',
        resolved.baseRpc,
        resolved.baseEndpoint,
        { originOnly: true },
      ),
    ),
  )

  const { apiKey: _apiKey, ...withoutKey } = resolved
  // With only the JSON-RPC URL of a caller's node, the wallet calls stay
  // unconfigured: sending them to the hosted endpoint would change the target.
  const tronWalletSettings = resolved.tronRpc === undefined ? resolved : withoutKey
  const sui = resolved.suiGrpcWeb

  return {
    solana,
    ethereum,
    avalanche,
    arbitrum: createArbitrumClient(documentedHttp(
      'arbitrum',
      resolved.arbitrumRpc,
      resolved.arbitrumEndpoint,
      ARBITRUM_BATCH_LIMIT,
    )),
    base,
    bitcoin: createBitcoinClient(new BitcoinHttpTransport(
      httpTarget(resolved, 'bitcoin.rpc', resolved.bitcoinRpc, resolved.endpoint),
    )),
    bsc: createBscClient(
      documentedHttp('bsc', resolved.bscRpc, resolved.bscEndpoint, BSC_BATCH_LIMIT),
    ),
    arc: createArcClient(
      documentedHttp('arc', resolved.arcRpc, resolved.arcEndpoint, ARC_BATCH_LIMIT),
    ),
    hyperliquid: createHyperliquidClient(documentedHttp(
      'hyperliquid',
      resolved.hyperliquidRpc,
      resolved.hyperliquidEndpoint,
      HYPERLIQUID_BATCH_LIMIT,
    )),
    kaia: createKaiaClient(
      documentedHttp('kaia', resolved.kaiaRpc, resolved.kaiaEndpoint, KAIA_BATCH_LIMIT),
    ),
    monad: createMonadClient(
      documentedHttp('monad', resolved.monadRpc, resolved.monadEndpoint, MONAD_BATCH_LIMIT),
    ),
    optimism: createOptimismClient(documentedHttp(
      'optimism',
      resolved.optimismRpc,
      resolved.optimismEndpoint,
      OPTIMISM_BATCH_LIMIT,
    )),
    polygon: createPolygonClient(documentedHttp(
      'polygon',
      resolved.polygonRpc,
      resolved.polygonEndpoint,
      POLYGON_BATCH_LIMIT,
    )),
    soneium: createSoneiumClient(documentedHttp(
      'soneium',
      resolved.soneiumRpc,
      resolved.soneiumEndpoint,
      SONEIUM_BATCH_LIMIT,
    )),
    robinhood: createRobinhoodClient(documentedHttp(
      'robinhood',
      resolved.robinhoodRpc,
      resolved.robinhoodEndpoint,
      ROBINHOOD_BATCH_LIMIT,
    )),
    near: createNearClient(new NearHttpTransport(
      httpTarget(resolved, 'near.rpc', resolved.nearRpc, resolved.nearEndpoint),
    )),
    sui: createSuiClient(new SuiGrpcWebTransport(httpTarget(
      resolved,
      'sui.grpc',
      sui && { headers: sui.headers, httpUrl: sui.baseUrl },
      resolved.suiEndpoint,
    ))),
    tron: createTronClient(
      documentedHttp('tron', resolved.tronRpc, resolved.tronEndpoint, TRON_BATCH_LIMIT),
      new TronHttpTransport(httpTarget(
        tronWalletSettings,
        'tron.wallet',
        resolved.tronHttp,
        resolved.tronEndpoint,
      )),
    ),
    account: new AccountClient(new RestTransport(
      httpTarget(resolved, 'account', undefined, resolved.accountEndpoint),
    )),
    swap: createSwapClient({ ethereum: ethereumHttp, avalanche: avalancheHttp }),
    usage: new UsageClient(new RestTransport(
      httpTarget(resolved, 'usage', undefined, resolved.userEndpoint),
    )),
    close: () => {
      solana.subscriptions.close()
      ethereum.subscriptions.close()
      base.subscriptions.close()
      avalanche.subscriptions.close()
    },
  }
}
