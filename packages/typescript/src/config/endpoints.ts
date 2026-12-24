// One endpoint: the settings of a caller's own, and the checks of its URL and headers.

import { ErpcConfigError } from '../errors'
import { headerEntries, isRecord } from '../shared/values'
import { wrapFetch } from '../transport/fetch'
import { DEFAULT_TIMEOUT_MS } from './defaults'

export interface RpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
  /** Subscriptions on this chain need it. */
  readonly webSocketUrl?: string
}

export interface ResolvedRpcEndpointConfig {
  readonly headers: Readonly<Record<string, string>>
  readonly httpUrl: URL
  readonly webSocketUrl?: URL
}

export const requireFetch = (provided?: typeof globalThis.fetch) => {
  const implementation = provided ?? globalThis.fetch
  if (typeof implementation !== 'function') {
    throw new ErpcConfigError(
      'A Fetch API implementation is required in this runtime',
    )
  }
  return wrapFetch(implementation)
}

export const normalizeLegacyEndpoint = (endpoint: URL): URL => {
  endpoint.search = ''
  endpoint.hash = ''
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') || '/'
  return endpoint
}

const explicitAuthority = (value: string): boolean =>
  /^[a-z][a-z\d+.-]*:\/\//iu.test(value)

const hasUserInfo = (value: string): boolean => {
  const separator = value.indexOf('://')
  if (separator === -1) return false
  const authorityAndPath = value.slice(separator + 3)
  const authority = authorityAndPath.split(/[/?#]/u, 1)[0] ?? ''
  return authority.length === 0 || authority.includes('@')
}

const parseAbsoluteUrl = (
  value: unknown,
  label: string,
  kind: 'HTTP(S)' | 'WS(S)',
): URL => {
  const invalid = () => new ErpcConfigError(`${label} must be an absolute ${kind} URL`)
  if (typeof value !== 'string') throw invalid()
  const input = value.trim()
  if (!input || !explicitAuthority(input) || input.includes('#') || hasUserInfo(input)) {
    throw invalid()
  }

  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw invalid()
  }

  const allowed = kind === 'HTTP(S)'
    ? url.protocol === 'http:' || url.protocol === 'https:'
    : url.protocol === 'ws:' || url.protocol === 'wss:'
  if (!allowed || !url.hostname || url.username || url.password) throw invalid()
  return url
}

const directHeaders = (
  value: unknown,
  namespace: string,
): Readonly<Record<string, string>> => {
  if (value === undefined) return {}
  if (!isRecord(value)) {
    throw new ErpcConfigError(`${namespace} headers must be string values`)
  }
  const result: Record<string, string> = {}
  for (const [name, header] of headerEntries(value)) {
    if (typeof header !== 'string') {
      throw new ErpcConfigError(`${namespace} headers must be string values`)
    }
    result[name] = header
  }
  return Object.freeze(result)
}

export const resolveRpcEndpoint = (
  value: unknown,
  namespace: string,
): ResolvedRpcEndpointConfig => {
  if (!isRecord(value)) {
    throw new ErpcConfigError(`${namespace} must define an HTTP(S) URL`)
  }
  const httpUrl = parseAbsoluteUrl(value.httpUrl, `${namespace}.httpUrl URL`, 'HTTP(S)')
  const webSocketUrl = value.webSocketUrl === undefined
    ? undefined
    : parseAbsoluteUrl(
      value.webSocketUrl,
      `${namespace}.webSocketUrl URL`,
      'WS(S)',
    )
  const headers = directHeaders(value.headers, namespace)
  return {
    headers,
    httpUrl,
    ...(webSocketUrl === undefined ? {} : { webSocketUrl }),
  }
}

export const resolveKey = (
  value: unknown,
  name: 'accessToken' | 'apiKey',
): string | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new ErpcConfigError(`${name} must be a string`)
  return value.trim() || undefined
}

/**
 * The error of a client that has neither a key nor an endpoint of the caller. `ownNode` is
 * a setting for such an endpoint.
 */
export const missingRpcKey = (ownNode: string): ErpcConfigError => new ErpcConfigError(
  `apiKey must not be empty; create an RPC key at https://dashboard.erpc.global/en/user/settings/rpc-keys, or set the endpoint of your own node, such as ${ownNode}`,
)

export const resolveTimeout = (value: number | undefined): number => {
  const timeoutMs = value ?? DEFAULT_TIMEOUT_MS
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) return timeoutMs
  throw new ErpcConfigError('timeoutMs must be a positive finite number')
}

/** What a client shows of `endpoint`: the host, and the path unless `originOnly`. */
export const publicEndpoint = (
  { host, pathname, protocol }: URL,
  originOnly = true,
): string => `${protocol}//${host}${originOnly ? '/' : pathname}`

/** Whether `endpoint` uses HTTPS, or HTTP to this machine. */
export const isHttpsOrLocal = (endpoint: URL): boolean =>
  endpoint.protocol === 'https:' ||
  (endpoint.protocol === 'http:' &&
    ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(endpoint.hostname))

/** An ERPC endpoint: `https://edge.erpc.global`, or the one that the caller names. */
export const resolveEndpoint = (value: string, name: string): URL => {
  let endpoint: URL
  try {
    endpoint = normalizeLegacyEndpoint(new URL(value))
  } catch {
    throw new ErpcConfigError('endpoint must be an absolute HTTP(S) URL')
  }
  if (endpoint.protocol === 'https:' || endpoint.protocol === 'http:') return endpoint
  throw new ErpcConfigError(`${name} must use HTTP or HTTPS`)
}

export const endpointWithPath = (endpoint: URL, path: string): URL => {
  const url = new URL(endpoint)
  const base = endpoint.pathname.replace(/\/+$/, '')
  url.pathname = `${base}/${path.replace(/^\/+/, '')}`
  return url
}

export const websocketUrl = (
  endpoint: URL,
  apiKey: string,
  path = '',
): URL => {
  const url = endpointWithPath(endpoint, path)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('api-key', apiKey)
  return url
}

/** Caller-owned Base endpoints. Subscriptions need `webSocketUrl`. */
export interface BaseRpcEndpointConfig extends RpcEndpointConfig {}

export interface ResolvedBitcoinRpcEndpointConfig {
  readonly headers: Readonly<Record<string, string>>
  readonly httpUrl: URL
}

export interface ResolvedArbitrumRpcEndpointConfig {
  readonly headers: Readonly<Record<string, string>>
  readonly httpUrl: URL
}

export interface ResolvedSuiGrpcWebEndpointConfig {
  readonly headers: Readonly<Record<string, string>>
  readonly baseUrl: URL
}

export const normalizeHostedEndpoint = (value: unknown, namespace: string): URL =>
  normalizeLegacyEndpoint(parseAbsoluteUrl(value, namespace, 'HTTP(S)'))

export const resolveSealedRpcEndpoint = (
  value: unknown,
  namespace: string,
): { readonly headers: Readonly<Record<string, string>>; readonly httpUrl: URL } => {
  if (!isRecord(value)) {
    throw new ErpcConfigError(`${namespace} must define an HTTP(S) URL`)
  }
  if (Object.prototype.hasOwnProperty.call(value, 'webSocketUrl')) {
    throw new ErpcConfigError(`${namespace} does not support WebSocket URLs`)
  }
  const httpUrl = parseAbsoluteUrl(value.httpUrl, `${namespace}.httpUrl URL`, 'HTTP(S)')
  const headers = directHeaders(value.headers, namespace)
  return { headers, httpUrl }
}

export const resolveSuiGrpcWebEndpoint = (
  value: unknown,
): ResolvedSuiGrpcWebEndpointConfig => {
  if (!isRecord(value)) {
    throw new ErpcConfigError('suiGrpcWeb must define a base HTTP(S) URL')
  }
  const baseUrl = parseAbsoluteUrl(value.baseUrl, 'suiGrpcWeb.baseUrl URL', 'HTTP(S)')
  const headers = directHeaders(value.headers, 'suiGrpcWeb')
  return { headers, baseUrl }
}
