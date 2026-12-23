// Checks the settings of createErpcClient, and fills in what is left out.

import { ErpcConfigError } from '../errors'
import {
  DEFAULT_ARBITRUM_ENDPOINT,
  DEFAULT_ARC_ENDPOINT,
  DEFAULT_BASE_ENDPOINT,
  DEFAULT_BSC_ENDPOINT,
  DEFAULT_HYPERLIQUID_ENDPOINT,
  DEFAULT_KAIA_ENDPOINT,
  DEFAULT_MONAD_ENDPOINT,
  DEFAULT_NEAR_ENDPOINT,
  DEFAULT_OPTIMISM_ENDPOINT,
  DEFAULT_POLYGON_ENDPOINT,
  DEFAULT_ROBINHOOD_ENDPOINT,
  DEFAULT_SONEIUM_ENDPOINT,
  DEFAULT_SUI_ENDPOINT,
  DEFAULT_TRON_ENDPOINT,
} from '../generated/rpc_network_contract'
import type { ErpcClientConfig, ResolvedErpcClientConfig } from './client_types'
import {
  DEFAULT_ACCOUNT_ENDPOINT,
  DEFAULT_AVALANCHE_ENDPOINT,
  DEFAULT_ENDPOINT,
  DEFAULT_USER_ENDPOINT,
} from './defaults'
import {
  normalizeHostedEndpoint,
  normalizeLegacyEndpoint,
  requireFetch,
  resolveApiKey,
  resolveRpcEndpoint,
  resolveSealedRpcEndpoint,
  resolveSuiGrpcWebEndpoint,
  resolveTimeout,
} from './endpoints'

/** The caller's own endpoint under `name`, or nothing when it is left out. */
const ownEndpoint = <Name extends keyof ErpcClientConfig, Endpoint>(
  config: ErpcClientConfig,
  name: Name,
  resolve: (value: unknown, namespace: string) => Endpoint,
): { readonly [Key in Name]?: Endpoint } => {
  const value = config[name]
  const own = value === undefined ? {} : { [name]: resolve(value, name) }
  return own as { readonly [Key in Name]?: Endpoint }
}

const ownEndpoints = (config: ErpcClientConfig) => ({
  ...ownEndpoint(config, 'solanaRpc', resolveRpcEndpoint),
  ...ownEndpoint(config, 'ethereumRpc', resolveRpcEndpoint),
  ...ownEndpoint(config, 'avalancheCRpc', resolveRpcEndpoint),
  ...ownEndpoint(config, 'arbitrumRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'baseRpc', resolveRpcEndpoint),
  ...ownEndpoint(config, 'bitcoinRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'bscRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'arcRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'hyperliquidRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'kaiaRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'monadRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'optimismRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'polygonRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'soneiumRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'robinhoodRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'nearRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'tronRpc', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'tronHttp', resolveSealedRpcEndpoint),
  ...ownEndpoint(config, 'suiGrpcWeb', resolveSuiGrpcWebEndpoint),
})

const hostedEndpoints = (config: ErpcClientConfig) => {
  const legacy = (value: string): URL => normalizeLegacyEndpoint(new URL(value))
  const hosted = (name: keyof ErpcClientConfig, fallback: string): URL =>
    normalizeHostedEndpoint(config[name] ?? fallback, name)
  try {
    return {
      endpoint: legacy(config.endpoint ?? DEFAULT_ENDPOINT),
      avalancheEndpoint: legacy(config.avalancheEndpoint ?? DEFAULT_AVALANCHE_ENDPOINT),
      arbitrumEndpoint: hosted('arbitrumEndpoint', DEFAULT_ARBITRUM_ENDPOINT),
      baseEndpoint: legacy(config.baseEndpoint ?? DEFAULT_BASE_ENDPOINT),
      bscEndpoint: hosted('bscEndpoint', DEFAULT_BSC_ENDPOINT),
      arcEndpoint: hosted('arcEndpoint', DEFAULT_ARC_ENDPOINT),
      hyperliquidEndpoint: hosted('hyperliquidEndpoint', DEFAULT_HYPERLIQUID_ENDPOINT),
      kaiaEndpoint: hosted('kaiaEndpoint', DEFAULT_KAIA_ENDPOINT),
      monadEndpoint: hosted('monadEndpoint', DEFAULT_MONAD_ENDPOINT),
      optimismEndpoint: hosted('optimismEndpoint', DEFAULT_OPTIMISM_ENDPOINT),
      polygonEndpoint: hosted('polygonEndpoint', DEFAULT_POLYGON_ENDPOINT),
      soneiumEndpoint: hosted('soneiumEndpoint', DEFAULT_SONEIUM_ENDPOINT),
      robinhoodEndpoint: hosted('robinhoodEndpoint', DEFAULT_ROBINHOOD_ENDPOINT),
      nearEndpoint: hosted('nearEndpoint', DEFAULT_NEAR_ENDPOINT),
      tronEndpoint: hosted('tronEndpoint', DEFAULT_TRON_ENDPOINT),
      suiEndpoint: hosted('suiEndpoint', DEFAULT_SUI_ENDPOINT),
      accountEndpoint: legacy(config.accountEndpoint ?? DEFAULT_ACCOUNT_ENDPOINT),
      userEndpoint: legacy(config.userEndpoint ?? DEFAULT_USER_ENDPOINT),
    }
  } catch (error) {
    if (error instanceof ErpcConfigError) throw error
    throw new ErpcConfigError('endpoint must be an absolute HTTP(S) URL')
  }
}

export const resolveConfig = (
  config: ErpcClientConfig,
): ResolvedErpcClientConfig => {
  const apiKey = resolveApiKey(config.apiKey)
  const own = ownEndpoints(config)
  if (apiKey === undefined && Object.keys(own).length === 0) {
    throw new ErpcConfigError('apiKey must not be empty')
  }

  const hosted = hostedEndpoints(config)
  for (const name of [
    'endpoint',
    'avalancheEndpoint',
    'baseEndpoint',
    'accountEndpoint',
    'userEndpoint',
  ] as const) {
    const { protocol } = hosted[name]
    if (protocol !== 'https:' && protocol !== 'http:') {
      throw new ErpcConfigError(`${name} must use HTTP or HTTPS`)
    }
  }

  const timeoutMs = resolveTimeout(config.timeoutMs)

  return {
    ...hosted,
    ...own,
    fetch: requireFetch(config.fetch),
    headers: config.headers ?? {},
    timeoutMs,
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(config.webSocket === undefined
      ? {}
      : { webSocket: config.webSocket }),
  }
}
