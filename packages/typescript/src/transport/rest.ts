import {
  ErpcAbortedError,
  ErpcHttpError,
  ErpcInvalidResponseError,
  ErpcNotConfiguredError,
  ErpcTimeoutError,
  requestVariants,
} from '../errors'
import { publicEndpoint } from '../config/endpoints'
import type { RpcSendOptions } from '../rpc/types'
import { httpError, transportError } from './failure'
import { mergeHeaders } from './fetch'
import { controlledSignal, type ControlledSignal } from './signal'

export type QueryValue =
  | boolean
  | number
  | readonly string[]
  | string
  | undefined

export type Query = Readonly<Record<string, QueryValue>>

export interface RestTransportConfig {
  readonly apiKey?: string
  readonly endpoint: URL
  readonly fetch: typeof globalThis.fetch
  readonly headers: Readonly<Record<string, string>>
  readonly timeoutMs: number
  readonly unavailableNamespace?: string
}

const normalizeError = (
  error: unknown,
  controlled: ControlledSignal,
  timeoutMs: number,
  external?: AbortSignal,
): Error => {
  if (
    error instanceof ErpcAbortedError ||
    error instanceof ErpcHttpError ||
    error instanceof ErpcInvalidResponseError ||
    error instanceof ErpcTimeoutError
  ) {
    return error
  }
  if (controlled.timedOut()) {
    return new ErpcTimeoutError(timeoutMs)
  }
  if (external?.aborted) return new ErpcAbortedError()
  return transportError(error)
}

const applyQuery = (url: URL, query?: Query): void => {
  if (!query) return
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) url.searchParams.append(key, item)
    } else {
      url.searchParams.set(key, String(value))
    }
  }
}

export class RestTransport {
  readonly #apiKey: string
  readonly #endpoint: URL
  readonly #fetch: typeof globalThis.fetch
  readonly #headers: Readonly<Record<string, string>>
  readonly #timeoutMs: number
  readonly #unavailableNamespace: string | undefined

  constructor(config: RestTransportConfig) {
    this.#apiKey = config.apiKey ?? ''
    this.#endpoint = new URL(config.endpoint)
    this.#fetch = config.fetch
    this.#headers = config.headers
    this.#timeoutMs = config.timeoutMs
    this.#unavailableNamespace = config.unavailableNamespace
  }

  // A getter, so that printing a client does not show the path.
  get endpoint(): string {
    return publicEndpoint(this.#endpoint, false)
  }

  url(path: string, query?: Query): URL {
    const url = new URL(this.#endpoint)
    const base = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')
    url.pathname = `${base}/${path.replace(/^\/+/, '')}`.replace(/\/{2,}/g, '/')
    applyQuery(url, query)
    return url
  }

  async get<TResult>(
    path: string,
    query?: Query,
    options: RpcSendOptions = {},
  ): Promise<TResult> {
    if (this.#unavailableNamespace !== undefined) {
      throw new ErpcNotConfiguredError(this.#unavailableNamespace)
    }
    const controlled = controlledSignal(this.#timeoutMs, options.signal)
    try {
      const response = await this.#get(path, query, controlled.signal)
      if (!response.ok) {
        throw await httpError(response, {
          credential: this.#apiKey,
          variants: requestVariants(false, this.#endpoint, this.#headers),
        }, false)
      }
      const text = await response.text()
      try {
        return JSON.parse(text) as TResult
      } catch {
        throw new ErpcInvalidResponseError('ERPC returned malformed JSON')
      }
    } catch (error) {
      throw normalizeError(error, controlled, this.#timeoutMs, options.signal)
    } finally {
      controlled.cleanup()
    }
  }

  #get(path: string, query: Query | undefined, signal: AbortSignal) {
    return this.#fetch(this.url(path, query), {
      method: 'GET',
      headers: mergeHeaders(this.#headers, {
        accept: 'application/json',
        authorization: `Bearer ${this.#apiKey}`,
      }),
      redirect: 'manual',
      signal,
    })
  }
}
