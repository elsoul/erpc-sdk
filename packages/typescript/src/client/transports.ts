import {
  requireFetch,
  resolveApiKey,
  resolveEndpoint,
  resolveRpcEndpoint,
  resolveTimeout,
  websocketUrl,
  type ResolvedRpcEndpointConfig,
} from '../config/endpoints'
import { ErpcConfigError } from '../errors'
import { HttpJsonRpcTransport, type HttpTransportConfig } from '../transport/http'
import { WebSocketJsonRpcTransport } from '../transport/websocket'

/** What every connection of a client shares. */
export interface ConnectionSettings {
  readonly apiKey?: string
  readonly fetch: typeof globalThis.fetch
  readonly headers: Readonly<Record<string, string>>
  readonly timeoutMs: number
  readonly webSocket?: typeof globalThis.WebSocket
}

export const unavailableEndpoint = (namespace: string): URL =>
  new URL(
    `https://unconfigured.invalid/${namespace.replace(/[^a-z\d._-]+/giu, '-')}`,
  )

/**
 * Where the calls of `namespace` go: the caller's own endpoint, or else ERPC with
 * the API key. Without either, a call says that `namespace` is not configured, and
 * nothing is sent.
 */
export const httpTarget = (
  { apiKey, fetch, headers, timeoutMs }: ConnectionSettings,
  namespace: string,
  direct: Pick<ResolvedRpcEndpointConfig, 'headers' | 'httpUrl'> | undefined,
  hosted: URL,
) => {
  if (direct !== undefined) {
    return { direct: true, endpoint: direct.httpUrl, fetch, headers: direct.headers, timeoutMs }
  }
  if (apiKey !== undefined) return { apiKey, endpoint: hosted, fetch, headers, timeoutMs }
  return {
    endpoint: unavailableEndpoint(namespace),
    fetch,
    headers: {},
    timeoutMs,
    unavailableNamespace: namespace,
  }
}

export const connectHttp = (
  settings: ConnectionSettings,
  namespace: string,
  direct: ResolvedRpcEndpointConfig | undefined,
  hosted: URL,
  policy: Pick<HttpTransportConfig, 'evmPath' | 'maxBatchSize'> = {},
): HttpJsonRpcTransport => {
  const target = httpTarget(settings, namespace, direct, hosted)
  return new HttpJsonRpcTransport(
    'unavailableNamespace' in target ? target : { ...target, ...policy },
  )
}

/** The same choice as `httpTarget`. A caller's own endpoint needs a `webSocketUrl`. */
export const connectWebSocket = (
  { apiKey, timeoutMs, webSocket }: ConnectionSettings,
  namespace: string,
  direct: ResolvedRpcEndpointConfig | undefined,
  hosted: URL,
  { originOnly = false, path = '' } = {},
): WebSocketJsonRpcTransport => {
  const shared = { timeoutMs, ...(webSocket === undefined ? {} : { webSocket }) }
  if (direct?.webSocketUrl !== undefined) {
    return new WebSocketJsonRpcTransport({
      ...shared,
      endpoint: direct.webSocketUrl,
      originOnly,
      redactionHeaders: direct.headers,
    })
  }
  if (direct === undefined && apiKey !== undefined) {
    return new WebSocketJsonRpcTransport({
      ...shared,
      endpoint: websocketUrl(hosted, apiKey, path),
    })
  }
  return new WebSocketJsonRpcTransport({
    endpoint: unavailableEndpoint(namespace),
    timeoutMs,
    unavailableNamespace: namespace,
  })
}

/** The settings of `createErpcClient` that a client for one chain takes too. */
export interface ChainClientConfig {
  readonly apiKey?: string
  readonly fetch?: typeof globalThis.fetch
  readonly headers?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly webSocket?: typeof globalThis.WebSocket
}

/**
 * Checks the settings of a client for one chain, in the order and with the words of
 * `createErpcClient`. `direct` and `hosted` are the name and the value of the setting
 * for the caller's own endpoint, and of the one for ERPC's.
 */
export const resolveChainConfig = (
  config: ChainClientConfig,
  direct: readonly [name: string, value: unknown],
  hosted: readonly [name: string, value: string],
) => {
  const apiKey = resolveApiKey(config.apiKey)
  const own = direct[1] === undefined
    ? undefined
    : resolveRpcEndpoint(direct[1], direct[0])
  if (apiKey === undefined && own === undefined) {
    throw new ErpcConfigError('apiKey must not be empty')
  }
  const endpoint = resolveEndpoint(hosted[1], hosted[0])
  const timeoutMs = resolveTimeout(config.timeoutMs)
  const settings: ConnectionSettings = {
    fetch: requireFetch(config.fetch),
    headers: config.headers ?? {},
    timeoutMs,
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(config.webSocket === undefined ? {} : { webSocket: config.webSocket }),
  }
  return { direct: own, hosted: endpoint, settings }
}
