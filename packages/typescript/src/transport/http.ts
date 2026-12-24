import {
  ErpcAbortedError,
  ErpcHttpError,
  ErpcInvalidResponseError,
  ErpcNotConfiguredError,
  ErpcTimeoutError,
  requestVariants,
} from '../errors'
import { endpointWithPath, publicEndpoint } from '../config/endpoints'
import { checkBatchSize, readAnswer } from './batch'
import { parseExactIntegers } from './exact_json'
import { httpError, throwRpcError, transportError, type SentSecrets } from './failure'
import { JSON_HEADERS, mergeHeaders } from './fetch'
import { requestIds, requestJson } from './request_json'
import { controlledSignal } from './signal'
import type {
  JsonRpcId,
  JsonRpcParams,
  JsonRpcResponse,
  RpcBatchCall,
  RpcTransportOptions,
} from '../rpc/types'
import { isRecord } from '../shared/values'

export interface HttpTransportConfig {
  readonly apiKey?: string
  readonly direct?: boolean
  readonly endpoint: URL
  /**
   * Avalanche: the C-Chain path below `endpoint`. A native method, which has a
   * dot in its name, is sent to `endpoint` itself.
   */
  readonly evmPath?: string
  readonly fetch: typeof globalThis.fetch
  readonly headers: Readonly<Record<string, string>>
  readonly maxBatchSize?: number
  readonly strictResponse?: boolean
  readonly timeoutMs: number
  readonly diagnosticEndpoint?: string
  readonly unavailableNamespace?: string
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ErpcInvalidResponseError('ERPC returned malformed JSON')
  }
}

const directRequestHeaders = (
  headers: Readonly<Record<string, string>>,
): Headers | Readonly<Record<string, string>> => {
  const merged = mergeHeaders(headers, JSON_HEADERS)
  try {
    return new Headers(merged)
  } catch {
    // `fetch` refuses an invalid header, and the error stays generic.
    return merged
  }
}

export class HttpJsonRpcTransport {
  readonly maxBatchSize: number

  readonly #apiKey: string
  readonly #direct: boolean
  readonly #publicEndpoint: string
  readonly #requestEndpoint: URL
  readonly #evmEndpoint: URL
  readonly #fetch: typeof globalThis.fetch
  readonly #headers: Readonly<Record<string, string>>
  readonly #secrets: SentSecrets
  readonly #strictResponse: boolean
  readonly #timeoutMs: number
  readonly #unavailableNamespace: string | undefined
  readonly #id = requestIds()

  constructor(config: HttpTransportConfig) {
    this.#apiKey = config.apiKey ?? ''
    this.#direct = config.direct ?? false
    this.#requestEndpoint = new URL(config.endpoint)
    this.#evmEndpoint = config.evmPath === undefined
      ? this.#requestEndpoint
      : endpointWithPath(this.#requestEndpoint, config.evmPath)
    this.#fetch = config.fetch
    this.#headers = config.headers
    this.#strictResponse = config.strictResponse ?? false
    this.#secrets = {
      credential: this.#apiKey,
      variants: requestVariants(this.#direct, this.#requestEndpoint, this.#headers),
    }
    this.#timeoutMs = config.timeoutMs
    this.#unavailableNamespace = config.unavailableNamespace
    this.maxBatchSize = config.maxBatchSize ?? 256
    this.#publicEndpoint = config.diagnosticEndpoint ??
      publicEndpoint(config.endpoint, this.#direct)
  }

  // A getter, so that printing a client does not show the path.
  get endpoint(): string {
    return this.#publicEndpoint
  }

  async request<TResult>(
    method: string,
    params?: JsonRpcParams,
    options: RpcTransportOptions = {},
  ): Promise<TResult> {
    this.#ensureConfigured()
    const id = this.#id()
    const request = { jsonrpc: '2.0', id, method, params }
    const endpoint = method.includes('.') ? this.#requestEndpoint : this.#evmEndpoint
    const response = await this.#post(endpoint, request, options)
    return this.#unwrap<TResult>(response, id)
  }

  async batch<TResult extends readonly unknown[]>(
    calls: readonly RpcBatchCall[],
    options: RpcTransportOptions = {},
  ): Promise<TResult> {
    this.#ensureConfigured()
    if (calls.length === 0) return [] as unknown as TResult
    checkBatchSize(calls, this.maxBatchSize)

    const requests = calls.map(({ method, params }) => (
      { jsonrpc: '2.0', id: this.#id(), method, params }
    ))
    const raw = await this.#post(this.#evmEndpoint, requests, options)
    if (!Array.isArray(raw)) {
      throwRpcError(raw, this.#secrets)
      throw new ErpcInvalidResponseError('ERPC returned a non-array batch response')
    }

    const answers = new Map<JsonRpcId, unknown>(requests.map(({ id }) => [id, undefined]))
    for (const response of raw) {
      if (!isRecord(response) || !('id' in response)) {
        throw new ErpcInvalidResponseError('ERPC returned an invalid batch item')
      }
      const id = response.id
      if (typeof id !== 'number' && typeof id !== 'string') {
        throw new ErpcInvalidResponseError('ERPC returned an invalid batch id')
      }
      if (!answers.has(id)) {
        throw new ErpcInvalidResponseError(
          'ERPC returned an unexpected batch response id',
        )
      }
      if (answers.get(id) !== undefined) {
        throw new ErpcInvalidResponseError(
          `ERPC returned duplicate batch response id ${String(id)}`,
        )
      }
      answers.set(id, response)
    }

    return [...answers].map(([id, response]) => readAnswer(options, () => {
      if (response === undefined) {
        throw new ErpcInvalidResponseError(
          `ERPC omitted batch response id ${String(id)}`,
        )
      }
      return this.#unwrap(response, id)
    })) as unknown as TResult
  }

  #ensureConfigured(): void {
    if (this.#unavailableNamespace !== undefined) {
      throw new ErpcNotConfiguredError(this.#unavailableNamespace)
    }
  }

  async #post(
    endpoint: URL,
    body: unknown,
    options: RpcTransportOptions,
  ): Promise<unknown> {
    if (this.#strictResponse && options.signal?.aborted) {
      throw new ErpcAbortedError()
    }

    const json = requestJson(body)
    const url = new URL(endpoint)
    if (!this.#direct) url.searchParams.set('api-key', this.#apiKey)
    const controlled = controlledSignal(this.#timeoutMs, options.signal)

    try {
      const response = await this.#fetch(url, {
        method: 'POST',
        headers: this.#direct
          ? directRequestHeaders(this.#headers)
          : mergeHeaders(this.#headers, { 'content-type': 'application/json' }),
        body: json,
        signal: controlled.signal,
        redirect: 'manual',
        ...(this.#direct ? { credentials: 'omit' as const } : {}),
      })
      if (!response.ok) {
        throw await httpError(response, this.#secrets)
      }
      const text = await response.text()
      return options.exactIntegers ? parseExactIntegers(text) : parseJson(text)
    } catch (error) {
      if (error instanceof ErpcHttpError || error instanceof ErpcInvalidResponseError) {
        throw error
      }
      if (controlled.timedOut()) throw new ErpcTimeoutError(this.#timeoutMs)
      if (options.signal?.aborted) throw new ErpcAbortedError()
      throw transportError(error)
    } finally {
      controlled.cleanup()
    }
  }

  #unwrap<TResult>(response: unknown, expectedId: JsonRpcId): TResult {
    if (!isRecord(response)) throw new ErpcInvalidResponseError()
    if (response.id !== expectedId) {
      throw new ErpcInvalidResponseError('ERPC returned an unexpected response id')
    }
    throwRpcError(response, this.#secrets)
    if (
      this.#strictResponse &&
      'error' in response &&
      response.error !== null &&
      response.error !== undefined
    ) {
      throw new ErpcInvalidResponseError()
    }
    if (!('result' in response)) throw new ErpcInvalidResponseError()
    return (response as unknown as JsonRpcResponse<TResult> & { result: TResult })
      .result
  }
}
