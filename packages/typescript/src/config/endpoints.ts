// One endpoint: the settings of a caller's own, and the checks of its URL and headers.

import { ErpcConfigError } from '../errors'
import { wrapFetch } from '../transport/fetch'
import { DEFAULT_TIMEOUT_MS } from './defaults'

export interface RpcEndpointConfig {
  readonly headers?: Readonly<Record<string, string>>
  readonly httpUrl: string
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

export const explicitAuthority = (value: string): boolean =>
  /^[a-z][a-z\d+.-]*:\/\//iu.test(value)

export const hasUserInfo = (value: string): boolean => {
  const separator = value.indexOf('://')
  if (separator === -1) return false
  const authorityAndPath = value.slice(separator + 3)
  const authority = authorityAndPath.split(/[/?#]/u, 1)[0] ?? ''
  return authority.length === 0 || authority.includes('@')
}

export const parseDirectUrl = (
  value: unknown,
  namespace: string,
  kind: 'HTTP(S)' | 'WS(S)',
): URL => {
  if (typeof value !== 'string') {
    throw new ErpcConfigError(`${namespace} URL must be an absolute ${kind} URL`)
  }
  const input = value.trim()
  if (!input || !explicitAuthority(input) || input.includes('#') || hasUserInfo(input)) {
    throw new ErpcConfigError(`${namespace} URL must be an absolute ${kind} URL`)
  }

  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new ErpcConfigError(`${namespace} URL must be an absolute ${kind} URL`)
  }

  const allowed = kind === 'HTTP(S)'
    ? url.protocol === 'http:' || url.protocol === 'https:'
    : url.protocol === 'ws:' || url.protocol === 'wss:'
  if (!allowed || !url.hostname || url.username || url.password) {
    throw new ErpcConfigError(`${namespace} URL must be an absolute ${kind} URL`)
  }
  return url
}

export const directHeaders = (
  value: unknown,
  namespace: string,
): Readonly<Record<string, string>> => {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ErpcConfigError(`${namespace} headers must be string values`)
  }
  const result: Record<string, string> = {}
  for (const [name, header] of Object.entries(value)) {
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
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ErpcConfigError(`${namespace} must define an HTTP(S) URL`)
  }
  const config = value as Record<string, unknown>
  const httpUrl = parseDirectUrl(config.httpUrl, `${namespace}.httpUrl`, 'HTTP(S)')
  const webSocketUrl = config.webSocketUrl === undefined
    ? undefined
    : parseDirectUrl(
      config.webSocketUrl,
      `${namespace}.webSocketUrl`,
      'WS(S)',
    )
  const headers = directHeaders(config.headers, namespace)
  return {
    headers,
    httpUrl,
    ...(webSocketUrl === undefined ? {} : { webSocketUrl }),
  }
}

export const resolveApiKey = (value: unknown): string | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new ErpcConfigError('apiKey must be a string')
  return value.trim() || undefined
}

export const resolveTimeout = (value: number | undefined): number => {
  const timeoutMs = value ?? DEFAULT_TIMEOUT_MS
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) return timeoutMs
  throw new ErpcConfigError('timeoutMs must be a positive finite number')
}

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

export const normalizeHostedEndpoint = (value: unknown, namespace: string): URL => {
  if (typeof value !== 'string') {
    throw new ErpcConfigError(`${namespace} must be an absolute HTTP(S) URL`)
  }
  const input = value.trim()
  if (!input || !explicitAuthority(input) || input.includes('#') || hasUserInfo(input)) {
    throw new ErpcConfigError(`${namespace} must be an absolute HTTP(S) URL`)
  }
  let endpoint: URL
  try {
    endpoint = new URL(input)
  } catch {
    throw new ErpcConfigError(`${namespace} must be an absolute HTTP(S) URL`)
  }
  if (
    (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:') ||
    !endpoint.hostname ||
    endpoint.username ||
    endpoint.password
  ) {
    throw new ErpcConfigError(`${namespace} must be an absolute HTTP(S) URL`)
  }
  return normalizeLegacyEndpoint(endpoint)
}

export const resolveSealedRpcEndpoint = (
  value: unknown,
  namespace: string,
): { readonly headers: Readonly<Record<string, string>>; readonly httpUrl: URL } => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ErpcConfigError(`${namespace} must define an HTTP(S) URL`)
  }
  const config = value as Record<string, unknown>
  if (Object.prototype.hasOwnProperty.call(config, 'webSocketUrl')) {
    throw new ErpcConfigError(`${namespace} does not support WebSocket URLs`)
  }
  const httpUrl = parseDirectUrl(config.httpUrl, `${namespace}.httpUrl`, 'HTTP(S)')
  const headers = directHeaders(config.headers, namespace)
  return { headers, httpUrl }
}

export const resolveSuiGrpcWebEndpoint = (
  value: unknown,
): ResolvedSuiGrpcWebEndpointConfig => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ErpcConfigError('suiGrpcWeb must define a base HTTP(S) URL')
  }
  const config = value as Record<string, unknown>
  const baseUrl = parseDirectUrl(config.baseUrl, 'suiGrpcWeb.baseUrl', 'HTTP(S)')
  const headers = directHeaders(config.headers, 'suiGrpcWeb')
  return { headers, baseUrl }
}
