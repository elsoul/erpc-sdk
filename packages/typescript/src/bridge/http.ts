// The time and size limits of a response, and the settings of the bridge client.

import { wrapFetch } from '../transport/fetch'
import { BridgeError, fail } from './errors'
import {
  DEFAULT_BUILDER_ENDPOINT,
  DEFAULT_EXPLORER_ENDPOINT,
  DEFAULT_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  requireRecord,
} from './request'
import type {
  JsonRecord,
  MayanSwiftV2BridgeConfig,
  MayanSwiftV2LocalBuildConfig,
  NormalizedBridgeConfig,
} from './types'

export interface RequestSignal {
  readonly signal: AbortSignal
  readonly timedOut: () => boolean
  readonly cleanup: () => void
}

export const requestSignal = (
  timeoutMs: number,
  external: AbortSignal | undefined,
): RequestSignal => {
  const controller = new AbortController()
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onAbort = (): void => controller.abort()
  if (external?.aborted) controller.abort()
  else external?.addEventListener('abort', onAbort, { once: true })
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timeout)
      external?.removeEventListener('abort', onAbort)
    },
  }
}

export const byteLength = (value: string): number =>
  new TextEncoder().encode(value).byteLength

const requestAbortError = (): DOMException =>
  new DOMException('The bridge provider request was aborted', 'AbortError')

export const throwIfRequestAborted = (
  controlled: RequestSignal,
  external: AbortSignal | undefined,
): void => {
  if (controlled.timedOut()) fail('BRIDGE_TIMEOUT')
  if (external?.aborted) fail('BRIDGE_ABORTED')
}

const readWithSignal = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> => {
  if (signal.aborted) throw signal.reason ?? requestAbortError()
  return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
    let settled = false
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(signal.reason ?? requestAbortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    let read: Promise<ReadableStreamReadResult<Uint8Array>>
    try {
      read = reader.read()
    } catch (error) {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
      return
    }
    void read.then(
      (result) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      },
    )
  })
}

export const cancelResponseBody = (response: Response): void => {
  const body = response.body
  if (body === null || response.bodyUsed) return
  try {
    void body.cancel().catch(() => undefined)
  } catch {
    // A body can already be locked or closed by the provider runtime.
  }
}

export const decodeResponseBody = async (
  response: Response,
  controlled: RequestSignal,
  external: AbortSignal | undefined,
): Promise<string> => {
  throwIfRequestAborted(controlled, external)
  const contentLength = response.headers.get('content-length')
  if (contentLength !== null && /^\d+$/u.test(contentLength)) {
    try {
      if (BigInt(contentLength) > BigInt(MAX_RESPONSE_BYTES)) {
        fail('BRIDGE_PROVIDER_INVALID_RESPONSE')
      }
    } catch {
      // An unrepresentable declaration is handled by the streaming byte cap.
    }
  }

  const body = response.body
  if (body === null) return ''

  let reader: ReadableStreamDefaultReader<Uint8Array>
  try {
    reader = body.getReader()
  } catch {
    return fail('BRIDGE_PROVIDER_TRANSPORT')
  }
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  let bodyComplete = false
  const releaseReader = (): void => {
    try {
      reader.releaseLock()
    } catch {
      // The provider runtime may keep a lock while an aborted read settles.
    }
  }
  try {
    while (true) {
      let result: ReadableStreamReadResult<Uint8Array>
      try {
        result = await readWithSignal(reader, controlled.signal)
      } catch (error) {
        throwIfRequestAborted(controlled, external)
        if (error instanceof BridgeError) throw error
        return fail('BRIDGE_PROVIDER_TRANSPORT')
      }
      throwIfRequestAborted(controlled, external)
      if (result.done) {
        bodyComplete = true
        break
      }
      const chunk = result.value
      if (!(chunk instanceof Uint8Array)) return fail('BRIDGE_PROVIDER_TRANSPORT')
      totalBytes += chunk.byteLength
      if (totalBytes > MAX_RESPONSE_BYTES) {
        fail('BRIDGE_PROVIDER_INVALID_RESPONSE')
      }
      chunks.push(chunk)
    }

    throwIfRequestAborted(controlled, external)
    const bytes = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      return fail('BRIDGE_PROVIDER_INVALID_RESPONSE')
    }
  } finally {
    if (!bodyComplete) {
      try {
        const cancellation = reader.cancel()
        void cancellation.then(releaseReader, releaseReader)
      } catch {
        // Cancellation is best-effort when a custom provider stream is stalled.
      }
    }
    releaseReader()
  }
}

const CONFIG_KEYS = new Set([
  'builderEndpoint',
  'explorerEndpoint',
  'builderApiKey',
  'allowUnauthenticatedBuild',
  'minimumQuoteValiditySeconds',
  'timeoutMs',
  'fetch',
  'localBuild',
])

export const endpointWithPath = (base: URL, path: string): URL =>
  new URL(path.replace(/^\/+/, ''), `${base.toString().replace(/\/+$/u, '')}/`)

const normalizeProviderEndpoint = (
  value: unknown,
  fallback: string,
  label: string,
): URL => {
  const sourceValue = value === undefined ? fallback : value
  if (typeof sourceValue !== 'string') return fail('BRIDGE_INVALID_ARGUMENT')
  const source = sourceValue
  if (source.length === 0 || source.trim() !== source) {
    fail('BRIDGE_INVALID_ARGUMENT')
  }
  if (!/^[a-z][a-z\d+.-]*:\/\//iu.test(source) || source.includes('#')) {
    fail('BRIDGE_INVALID_ARGUMENT')
  }
  const authorityStart = source.indexOf('://') + 3
  const authority = source.slice(authorityStart).split(/[/?#]/u, 1)[0] ?? ''
  if (authority.length === 0 || authority.includes('@')) fail('BRIDGE_INVALID_ARGUMENT')

  let endpoint: URL
  try {
    endpoint = new URL(source)
  } catch {
    return fail('BRIDGE_INVALID_ARGUMENT')
  }
  if (
    endpoint.protocol !== 'https:' &&
    !(endpoint.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]', '::1'].includes(endpoint.hostname))
  ) {
    fail('BRIDGE_INVALID_ARGUMENT')
  }
  if (
    !endpoint.hostname ||
    endpoint.username ||
    endpoint.password ||
    source.includes('?') ||
    endpoint.search ||
    endpoint.hash
  ) {
    fail('BRIDGE_INVALID_ARGUMENT')
  }
  // Touching port forces URL's parser to have accepted a valid numeric port;
  // malformed ports fail in the constructor above.
  if (endpoint.port !== '' && (!/^\d+$/u.test(endpoint.port) || Number(endpoint.port) > 65535)) {
    fail('BRIDGE_INVALID_ARGUMENT')
  }
  endpoint.pathname = endpoint.pathname.replace(/\/+$/u, '') || '/'
  if (!endpoint.pathname.startsWith('/')) fail('BRIDGE_INVALID_ARGUMENT')
  void label
  return endpoint as URL
}

export const normalizeBridgeConfig = (
  config: MayanSwiftV2BridgeConfig | undefined,
): NormalizedBridgeConfig => {
  const value: JsonRecord = config === undefined
    ? {}
    : requireRecord(config, 'BRIDGE_INVALID_ARGUMENT')
  if (Object.keys(value).some((key) => !CONFIG_KEYS.has(key))) {
    fail('BRIDGE_INVALID_ARGUMENT')
  }
  const builderEndpoint = normalizeProviderEndpoint(
    value.builderEndpoint,
    DEFAULT_BUILDER_ENDPOINT,
    'builderEndpoint',
  )
  const explorerEndpoint = normalizeProviderEndpoint(
    value.explorerEndpoint,
    DEFAULT_EXPLORER_ENDPOINT,
    'explorerEndpoint',
  )
  let builderApiKey: string | undefined
  if (value.builderApiKey !== undefined) {
    const builderApiKeyValue = value.builderApiKey
    if (
      typeof builderApiKeyValue !== 'string' ||
      /[\u0000-\u001f\u007f]/u.test(builderApiKeyValue)
    ) {
      fail('BRIDGE_INVALID_ARGUMENT')
    }
    const validatedBuilderApiKey = builderApiKeyValue as string
    builderApiKey = validatedBuilderApiKey.length === 0
      ? undefined
      : validatedBuilderApiKey
  }
  const allowUnauthenticatedBuildValue = value.allowUnauthenticatedBuild ?? false
  if (typeof allowUnauthenticatedBuildValue !== 'boolean') {
    fail('BRIDGE_INVALID_ARGUMENT')
  }
  const allowUnauthenticatedBuild = allowUnauthenticatedBuildValue as boolean
  const minimumQuoteValiditySecondsValue = value.minimumQuoteValiditySeconds ?? 60
  if (
    typeof minimumQuoteValiditySecondsValue !== 'number' ||
    !Number.isSafeInteger(minimumQuoteValiditySecondsValue) ||
    minimumQuoteValiditySecondsValue < 0 ||
    minimumQuoteValiditySecondsValue > 300
  ) {
    fail('BRIDGE_INVALID_ARGUMENT')
  }
  const minimumQuoteValiditySeconds = minimumQuoteValiditySecondsValue as number
  const timeoutMsValue = value.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (typeof timeoutMsValue !== 'number' || !Number.isSafeInteger(timeoutMsValue) || timeoutMsValue <= 0) {
    fail('BRIDGE_INVALID_ARGUMENT')
  }
  const timeoutMs = timeoutMsValue as number
  const implementation = value.fetch ?? globalThis.fetch
  if (typeof implementation !== 'function') fail('BRIDGE_INVALID_ARGUMENT')
  let localBuild: MayanSwiftV2LocalBuildConfig | undefined
  if (value.localBuild !== undefined) {
    const localBuildValue = requireRecord(value.localBuild, 'BRIDGE_INVALID_ARGUMENT')
    const localBuildKeys = new Set(['sourceSwapEndpoint', 'ethereumRpc', 'solanaRpc'])
    if (Object.keys(localBuildValue).some((key) => !localBuildKeys.has(key))) {
      fail('BRIDGE_INVALID_ARGUMENT')
    }
    localBuild = localBuildValue as MayanSwiftV2LocalBuildConfig
  }
  return Object.freeze({
    builderEndpoint,
    explorerEndpoint,
    ...(builderApiKey === undefined ? {} : { builderApiKey }),
    allowUnauthenticatedBuild,
    minimumQuoteValiditySeconds,
    timeoutMs,
    fetch: wrapFetch(implementation as typeof globalThis.fetch),
    ...(localBuild === undefined ? {} : { localBuild }),
  })
}
