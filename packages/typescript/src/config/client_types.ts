// The settings of createErpcClient, as a caller writes them and after the check.

import type { ArbitrumRpcEndpointConfig } from '../rpc/arbitrum'
import type { ArcRpcEndpointConfig } from '../rpc/arc'
import type { BitcoinRpcEndpointConfig } from '../rpc/bitcoin'
import type { BscRpcEndpointConfig } from '../rpc/bsc'
import type { HyperliquidRpcEndpointConfig } from '../rpc/hyperliquid'
import type { KaiaRpcEndpointConfig } from '../rpc/kaia'
import type { MonadRpcEndpointConfig } from '../rpc/monad'
import type { NearRpcEndpointConfig } from '../rpc/near'
import type { OptimismRpcEndpointConfig } from '../rpc/optimism'
import type { PolygonRpcEndpointConfig } from '../rpc/polygon'
import type { RobinhoodRpcEndpointConfig } from '../rpc/robinhood'
import type { SoneiumRpcEndpointConfig } from '../rpc/soneium'
import type { SuiGrpcWebEndpointConfig } from '../rpc/sui'
import type { TronHttpEndpointConfig, TronRpcEndpointConfig } from '../rpc/tron'
import type {
  BaseRpcEndpointConfig,
  ResolvedArbitrumRpcEndpointConfig,
  ResolvedBitcoinRpcEndpointConfig,
  ResolvedRpcEndpointConfig,
  ResolvedSuiGrpcWebEndpointConfig,
  RpcEndpointConfig,
} from './endpoints'

export interface ErpcClientConfig {
  readonly accountEndpoint?: string
  readonly apiKey?: string
  readonly avalancheEndpoint?: string
  readonly avalancheCRpc?: RpcEndpointConfig
  readonly arbitrumEndpoint?: string
  readonly arbitrumRpc?: ArbitrumRpcEndpointConfig
  readonly baseEndpoint?: string
  readonly baseRpc?: BaseRpcEndpointConfig
  readonly bitcoinRpc?: BitcoinRpcEndpointConfig
  readonly bscEndpoint?: string
  readonly bscRpc?: BscRpcEndpointConfig
  readonly arcEndpoint?: string
  readonly arcRpc?: ArcRpcEndpointConfig
  readonly endpoint?: string
  readonly ethereumRpc?: RpcEndpointConfig
  readonly fetch?: typeof globalThis.fetch
  readonly headers?: Readonly<Record<string, string>>
  readonly hyperliquidEndpoint?: string
  readonly hyperliquidRpc?: HyperliquidRpcEndpointConfig
  readonly kaiaEndpoint?: string
  readonly kaiaRpc?: KaiaRpcEndpointConfig
  readonly monadEndpoint?: string
  readonly monadRpc?: MonadRpcEndpointConfig
  readonly nearEndpoint?: string
  readonly nearRpc?: NearRpcEndpointConfig
  readonly optimismEndpoint?: string
  readonly optimismRpc?: OptimismRpcEndpointConfig
  readonly polygonEndpoint?: string
  readonly polygonRpc?: PolygonRpcEndpointConfig
  readonly robinhoodEndpoint?: string
  readonly robinhoodRpc?: RobinhoodRpcEndpointConfig
  readonly tronEndpoint?: string
  readonly tronRpc?: TronRpcEndpointConfig
  /** The base URL of a TRON node's HTTP API, for `tron.wallet` and `tron.walletSolidity`. */
  readonly tronHttp?: TronHttpEndpointConfig
  readonly suiEndpoint?: string
  readonly suiGrpcWeb?: SuiGrpcWebEndpointConfig
  readonly soneiumEndpoint?: string
  readonly soneiumRpc?: SoneiumRpcEndpointConfig
  readonly solanaRpc?: RpcEndpointConfig
  /** The limit for each call, in milliseconds. Without it, 30_000. */
  readonly timeoutMs?: number
  readonly userEndpoint?: string
  /**
   * The WebSocket class for subscriptions. Without it, that of the runtime. That of the `ws`
   * package works too, but its types need a cast.
   */
  readonly webSocket?: typeof globalThis.WebSocket
}

export interface ResolvedErpcClientConfig {
  readonly accountEndpoint: URL
  readonly apiKey?: string
  readonly avalancheEndpoint: URL
  readonly avalancheCRpc?: ResolvedRpcEndpointConfig
  readonly arbitrumEndpoint: URL
  readonly arbitrumRpc?: ResolvedArbitrumRpcEndpointConfig
  readonly baseEndpoint: URL
  readonly baseRpc?: ResolvedRpcEndpointConfig
  readonly bitcoinRpc?: ResolvedBitcoinRpcEndpointConfig
  readonly bscEndpoint: URL
  readonly bscRpc?: ResolvedRpcEndpointConfig
  readonly arcEndpoint: URL
  readonly arcRpc?: ResolvedRpcEndpointConfig
  readonly endpoint: URL
  readonly ethereumRpc?: ResolvedRpcEndpointConfig
  readonly fetch: typeof globalThis.fetch
  readonly headers: Readonly<Record<string, string>>
  readonly optimismEndpoint: URL
  readonly optimismRpc?: ResolvedRpcEndpointConfig
  readonly polygonEndpoint: URL
  readonly polygonRpc?: ResolvedRpcEndpointConfig
  readonly kaiaEndpoint: URL
  readonly kaiaRpc?: ResolvedRpcEndpointConfig
  readonly hyperliquidEndpoint: URL
  readonly hyperliquidRpc?: ResolvedRpcEndpointConfig
  readonly monadEndpoint: URL
  readonly monadRpc?: ResolvedRpcEndpointConfig
  readonly nearEndpoint: URL
  readonly nearRpc?: ResolvedRpcEndpointConfig
  readonly soneiumEndpoint: URL
  readonly soneiumRpc?: ResolvedRpcEndpointConfig
  readonly robinhoodEndpoint: URL
  readonly robinhoodRpc?: ResolvedRpcEndpointConfig
  readonly tronEndpoint: URL
  readonly tronRpc?: ResolvedRpcEndpointConfig
  readonly tronHttp?: ResolvedRpcEndpointConfig
  readonly suiEndpoint: URL
  readonly suiGrpcWeb?: ResolvedSuiGrpcWebEndpointConfig
  readonly solanaRpc?: ResolvedRpcEndpointConfig
  readonly timeoutMs: number
  readonly userEndpoint: URL
  readonly webSocket?: typeof globalThis.WebSocket
}
