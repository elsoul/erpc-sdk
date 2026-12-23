// Fetches the swap that an order needs first on the source chain.

import { MAX_RESPONSE_BYTES } from '../bridge/request'
import type { BridgeRequestOptions } from '../bridge/types'
import { isHttpsOrLocal } from '../config/endpoints'
import { ErpcHttpError } from '../errors'
import { controlledSignal } from '../transport/signal'
import { parseJsonObject } from './encoding'
import {
  SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT,
  type MayanSwiftV2LocalRuntimeConfig,
} from './types'

export const endpointUrl = (value: unknown): URL => {
  const source = value === undefined ? SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT : value
  if (typeof source !== 'string' || source.length === 0 || source.trim() !== source) throw new Error('endpoint')
  let endpoint: URL
  try {
    endpoint = new URL(source)
  } catch {
    throw new Error('endpoint')
  }
  if (
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
    !isHttpsOrLocal(endpoint)
  ) throw new Error('endpoint')
  endpoint.pathname = endpoint.pathname.replace(/\/+$/u, '') || '/'
  return endpoint
}

export const sourceSwapUrl = (
  endpoint: URL,
  chain: 'evm' | 'solana',
  params: readonly (readonly [string, string | number | boolean])[],
): URL => {
  const result = new URL(endpoint)
  const basePath = result.pathname.replace(/\/+$/u, '')
  result.pathname = `${basePath}/get-swap/${chain}`.replace(/\/{2,}/gu, '/')
  for (const [key, value] of params) result.searchParams.append(key, String(value))
  return result
}

interface SourceSwapResponse {
  readonly text: string
  readonly root: Record<string, unknown>
}

export class SourceResponseInvalidError extends Error {
  constructor() {
    super('invalid source response')
    this.name = 'SourceResponseInvalidError'
  }
}

const disposeResponseBody = (response: Response): void => {
  if (response.body === null) return
  try {
    const reader = response.body.getReader()
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  } catch {
    // Best effort: a disturbed or already-locked body is already unusable.
  }
}

export const readSourceResponseText = async (
  response: Response,
  signal: AbortSignal,
): Promise<string> => {
  const declaredLength = response.headers.get('content-length')
  if (declaredLength !== null && /^\d+$/u.test(declaredLength) && Number(declaredLength) > MAX_RESPONSE_BYTES) {
    disposeResponseBody(response)
    throw new SourceResponseInvalidError()
  }
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let complete = false
  let abortListener: (() => void) | undefined
  try {
    while (true) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError')
      const abortPromise = new Promise<never>((_resolve, reject) => {
        abortListener = () => reject(new DOMException('aborted', 'AbortError'))
        signal.addEventListener('abort', abortListener, { once: true })
      })
      let result: ReadableStreamReadResult<Uint8Array>
      try {
        result = await Promise.race([reader.read(), abortPromise])
      } finally {
        if (abortListener !== undefined) signal.removeEventListener('abort', abortListener)
        abortListener = undefined
      }
      if (result.done) {
        complete = true
        break
      }
      if (!(result.value instanceof Uint8Array)) throw new SourceResponseInvalidError()
      total += result.value.byteLength
      if (total > MAX_RESPONSE_BYTES) throw new SourceResponseInvalidError()
      chunks.push(result.value)
    }
  } finally {
    if (!complete) {
      try { await reader.cancel() } catch { /* best effort */ }
    }
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new SourceResponseInvalidError()
  }
}

export const fetchSourceSwap = async (
  runtime: MayanSwiftV2LocalRuntimeConfig,
  url: URL,
  options: BridgeRequestOptions | undefined,
): Promise<SourceSwapResponse> => {
  const controlled = controlledSignal(runtime.timeoutMs, options?.signal)
  try {
    const response = await runtime.fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      credentials: 'omit',
      redirect: 'manual',
      signal: controlled.signal,
    })
    if (!response.ok) {
      disposeResponseBody(response)
      runtime.fail('BRIDGE_PROVIDER_HTTP')
    }
    const text = await readSourceResponseText(response, controlled.signal)
    let root: Record<string, unknown>
    try {
      root = parseJsonObject(text)
    } catch {
      runtime.fail('BRIDGE_PROVIDER_INVALID_RESPONSE')
    }
    return { text, root }
  } catch (error) {
    if (error instanceof Error && error.name === 'BridgeError') throw error
    if (error instanceof SourceResponseInvalidError) runtime.fail('BRIDGE_PROVIDER_INVALID_RESPONSE')
    if (runtime.fail && controlled.timedOut()) runtime.fail('BRIDGE_TIMEOUT')
    if (options?.signal?.aborted) runtime.fail('BRIDGE_ABORTED')
    if (error instanceof ErpcHttpError) runtime.fail('BRIDGE_PROVIDER_HTTP')
    runtime.fail('BRIDGE_PROVIDER_TRANSPORT')
  } finally {
    controlled.cleanup()
  }
}
