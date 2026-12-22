import {
  ErpcAbortedError,
  ErpcConfigError,
  ErpcInvalidResponseError,
  ErpcJsonRpcError,
  ErpcNotConfiguredError,
  ErpcTimeoutError,
  ErpcTransportError,
  directRedactionVariants,
  redactJsonRpcError,
} from '../errors'
import type { JsonRpcTransport } from '../rpc/client'
import { parseExactIntegers } from './exact_json'
import type {
  JsonRpcErrorObject,
  JsonRpcId,
  JsonRpcParams,
  RpcBatchCall,
  RpcTransportOptions,
} from '../rpc/types'

export interface RpcNotification {
  readonly jsonrpc: '2.0'
  readonly method: string
  readonly params: unknown
}

export type RpcNotificationListener = (notification: RpcNotification) => void

export interface WebSocketTransportConfig {
  readonly endpoint: URL
  readonly maxBatchSize?: number
  /** Leaves the path out of `endpoint`, because it may hold a key. */
  readonly originOnly?: boolean
  readonly redactionHeaders?: Readonly<Record<string, string>>
  readonly timeoutMs: number
  readonly unavailableNamespace?: string
  readonly webSocket?: typeof globalThis.WebSocket
}

interface PendingResponse {
  readonly cleanup: () => void
  readonly exactIntegers: boolean
  readonly reject: (reason: unknown) => void
  readonly resolve: (value: unknown) => void
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isRpcError = (value: unknown): value is JsonRpcErrorObject =>
  isObject(value) &&
  typeof value.code === 'number' &&
  typeof value.message === 'string'

const publicEndpoint = (endpoint: URL, originOnly = false): string => {
  const url = new URL(endpoint)
  if (originOnly) url.pathname = '/'
  url.search = ''
  url.hash = ''
  return url.toString()
}

export class WebSocketJsonRpcTransport implements JsonRpcTransport {
  readonly maxBatchSize: number

  readonly #connectionUrl: string
  readonly #credential: string | undefined
  readonly #listeners = new Map<RpcNotificationListener, (() => void) | undefined>()
  readonly #pending = new Map<JsonRpcId, PendingResponse>()
  readonly #publicEndpoint: string
  readonly #redactionVariants: readonly string[]
  readonly #timeoutMs: number
  readonly #unavailableNamespace: string | undefined
  readonly #webSocket?: typeof globalThis.WebSocket
  #closed = false
  #connectPromise: Promise<void> | undefined
  #nextId = 1
  #socket: WebSocket | undefined

  constructor(config: WebSocketTransportConfig) {
    const implementation = config.webSocket ?? globalThis.WebSocket
    if (typeof implementation === 'function') this.#webSocket = implementation
    this.#credential = config.endpoint.searchParams.get('api-key') ?? undefined
    this.#connectionUrl = config.endpoint.toString()
    this.#publicEndpoint = publicEndpoint(config.endpoint, config.originOnly)
    this.maxBatchSize = config.maxBatchSize ?? 256
    this.#redactionVariants = directRedactionVariants(
      config.endpoint,
      config.redactionHeaders,
    )
    this.#timeoutMs = config.timeoutMs
    this.#unavailableNamespace = config.unavailableNamespace
  }

  // A getter, so that printing a client does not show the path.
  get endpoint(): string {
    return this.#publicEndpoint
  }

  /** Whether the caller has closed the connection and not opened it again. */
  get closed(): boolean {
    return this.#closed
  }

  async connect(): Promise<void> {
    if (this.#socket?.readyState === 1) return
    if (this.#connectPromise) return this.#connectPromise
    if (this.#unavailableNamespace !== undefined) {
      throw new ErpcNotConfiguredError(this.#unavailableNamespace)
    }
    if (!this.#webSocket) {
      throw new ErpcConfigError(
        'A WebSocket implementation is required for subscriptions',
      )
    }

    this.#closed = false
    this.#connectPromise = new Promise<void>((resolve, reject) => {
      let socket: WebSocket
      try {
        socket = new this.#webSocket!(this.#connectionUrl)
      } catch {
        reject(new ErpcTransportError('Unable to connect to ERPC WebSocket'))
        return
      }
      this.#socket = socket

      const timeout = setTimeout(() => {
        try {
          socket.close()
        } catch {
          // The timeout result is stable even when a custom socket rejects close.
        }
        reject(new ErpcTimeoutError(this.#timeoutMs))
      }, this.#timeoutMs)

      socket.addEventListener(
        'open',
        () => {
          clearTimeout(timeout)
          resolve()
        },
        { once: true },
      )
      socket.addEventListener(
        'error',
        () => {
          clearTimeout(timeout)
          reject(new ErpcTransportError('Unable to connect to ERPC WebSocket'))
        },
        { once: true },
      )
      socket.addEventListener('message', (event: MessageEvent<unknown>) => {
        void this.#onMessage(event.data)
      })
      socket.addEventListener('close', () => {
        // After `close`, this may arrive when the next connection is already open.
        if (this.#socket === socket) this.#disconnected()
      })
    }).catch((error: unknown) => {
      this.#connectPromise = undefined
      throw error
    })

    return this.#connectPromise
  }

  close(code = 1000, reason = 'Client closed connection'): void {
    const socket = this.#socket
    this.#closed = true
    this.#disconnected()
    socket?.close(code, reason)
  }

  #disconnected(): void {
    this.#socket = undefined
    this.#connectPromise = undefined
    const error = new ErpcTransportError('ERPC WebSocket connection closed')
    for (const pending of this.#pending.values()) {
      pending.cleanup()
      pending.reject(error)
    }
    this.#pending.clear()
    for (const [listener, onEnd] of this.#listeners) {
      if (!onEnd) continue
      this.#listeners.delete(listener)
      onEnd()
    }
  }

  /** With `onEnd`, the listener is removed when the connection ends, and `onEnd` is called. */
  onNotification(listener: RpcNotificationListener, onEnd?: () => void): () => void {
    this.#listeners.set(listener, onEnd)
    return () => this.#listeners.delete(listener)
  }

  async request<TResult>(
    method: string,
    params?: JsonRpcParams,
    options: RpcTransportOptions = {},
  ): Promise<TResult> {
    await this.#open()
    const id = this.#id()
    const promise = this.#waitFor<TResult>(id, options)
    const request: Record<string, unknown> = { jsonrpc: '2.0', id, method }
    if (params !== undefined) request.params = params
    this.#send(request, id)
    return promise
  }

  async batch<TResult extends readonly unknown[]>(
    calls: readonly RpcBatchCall[],
    options: RpcTransportOptions = {},
  ): Promise<TResult> {
    if (this.#unavailableNamespace !== undefined) {
      throw new ErpcNotConfiguredError(this.#unavailableNamespace)
    }
    if (calls.length === 0) return [] as unknown as TResult
    if (calls.length > this.maxBatchSize) {
      throw new ErpcInvalidResponseError(
        `A batch may contain at most ${this.maxBatchSize} calls`,
      )
    }

    await this.#open()
    const requests = calls.map((call) => {
      const id = this.#id()
      const request: Record<string, unknown> = {
        jsonrpc: '2.0',
        id,
        method: call.method,
      }
      if (call.params !== undefined) request.params = call.params
      return { id, request, response: this.#waitFor(id, options) }
    })

    try {
      this.#socket?.send(JSON.stringify(requests.map(({ request }) => request)))
    } catch (error) {
      for (const { id } of requests) this.#reject(id, error)
    }
    return Promise.all(requests.map(({ response }) => response)) as unknown as Promise<TResult>
  }

  async #open(): Promise<void> {
    await this.connect()
    // `close` may have been called while this call waited.
    if (!this.#socket) throw new ErpcTransportError('ERPC WebSocket connection closed')
  }

  #id(): number {
    const id = this.#nextId
    this.#nextId = id >= Number.MAX_SAFE_INTEGER ? 1 : id + 1
    return id
  }

  #send(request: unknown, id: JsonRpcId): void {
    try {
      this.#socket?.send(JSON.stringify(request))
    } catch (error) {
      this.#reject(id, error)
    }
  }

  #waitFor<TResult>(
    id: JsonRpcId,
    options: RpcTransportOptions,
  ): Promise<TResult> {
    return new Promise<TResult>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(id)
        reject(new ErpcTimeoutError(this.#timeoutMs))
      }, this.#timeoutMs)

      const abort = () => {
        clearTimeout(timeout)
        this.#pending.delete(id)
        reject(new ErpcAbortedError())
      }
      options.signal?.addEventListener('abort', abort, { once: true })

      const cleanup = () => {
        clearTimeout(timeout)
        options.signal?.removeEventListener('abort', abort)
      }
      this.#pending.set(id, {
        resolve: (value) => resolve(value as TResult),
        reject,
        cleanup,
        exactIntegers: options.exactIntegers === true,
      })
      if (options.signal?.aborted) abort()
    })
  }

  #reject(id: JsonRpcId, _reason: unknown): void {
    const pending = this.#pending.get(id)
    if (!pending) return
    pending.cleanup()
    this.#pending.delete(id)
    // A custom WebSocket implementation may include its connection URL in a
    // thrown error, so never retain the original error as a public cause.
    pending.reject(
      new ErpcTransportError('Unable to send ERPC WebSocket request'),
    )
  }

  async #onMessage(data: unknown): Promise<void> {
    const text = await this.#messageText(data)
    if (text === null) return

    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      return
    }

    let exact: unknown
    const parseExact = () => (exact ??= parseExactIntegers(text))
    if (Array.isArray(parsed)) {
      parsed.forEach((item, index) =>
        this.#dispatch(item, () => (parseExact() as readonly unknown[])[index]))
    } else {
      this.#dispatch(parsed, parseExact)
    }
  }

  async #messageText(data: unknown): Promise<string | null> {
    if (typeof data === 'string') return data
    if (data instanceof ArrayBuffer) return new TextDecoder().decode(data)
    if (ArrayBuffer.isView(data)) {
      return new TextDecoder().decode(
        new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      )
    }
    if (typeof Blob !== 'undefined' && data instanceof Blob) return data.text()
    return null
  }

  /** `readExact` reads the same message again for a call that asked for exact integers. */
  #dispatch(message: unknown, readExact: () => unknown): void {
    if (!isObject(message)) return
    const id = message.id
    if (typeof id === 'number' || typeof id === 'string') {
      const pending = this.#pending.get(id)
      if (!pending) return
      pending.cleanup()
      this.#pending.delete(id)
      let answer = message
      if (pending.exactIntegers) {
        try {
          answer = readExact() as Record<string, unknown>
        } catch (error) {
          pending.reject(error)
          return
        }
      }
      if (isRpcError(answer.error)) {
        pending.reject(
          new ErpcJsonRpcError(
            redactJsonRpcError(
              answer.error,
              this.#credential,
              this.#redactionVariants,
            ),
          ),
        )
      }
      else if ('result' in answer) pending.resolve(answer.result)
      else pending.reject(new ErpcInvalidResponseError())
      return
    }

    if (
      message.jsonrpc === '2.0' &&
      typeof message.method === 'string' &&
      'params' in message
    ) {
      const notification: RpcNotification = {
        jsonrpc: '2.0',
        method: message.method,
        params: message.params,
      }
      for (const listener of this.#listeners.keys()) listener(notification)
    }
  }
}
