import {
  ErpcAbortedError,
  ErpcConfigError,
  ErpcInvalidResponseError,
  ErpcNotConfiguredError,
  ErpcTimeoutError,
  ErpcTransportError,
  requestVariants,
} from '../errors'
import { publicEndpoint } from '../config/endpoints'
import type { JsonRpcTransport } from '../rpc/client'
import { checkBatchSize, readAnswer } from './batch'
import { parseExactIntegers } from './exact_json'
import { connectionClosed, throwRpcError, transportError, type SentSecrets } from './failure'
import { NotificationRoutes } from './notification_routes'
import { requestIds, requestJson } from './request_json'
import type {
  JsonRpcId,
  JsonRpcParams,
  RpcBatchCall,
  RpcTransportOptions,
} from '../rpc/types'
import { isRecord } from '../shared/values'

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
  /** @internal The URL has an RPC key of ERPC. That of another endpoint may look the same. */
  readonly rpcKey?: boolean
  readonly timeoutMs: number
  readonly unavailableNamespace?: string
  readonly webSocket?: typeof globalThis.WebSocket
}

interface PendingResponse {
  readonly cleanup: () => void
  readonly options: RpcTransportOptions
  readonly reject: (reason: unknown) => void
  readonly resolve: (value: unknown) => void
}

export class WebSocketJsonRpcTransport implements JsonRpcTransport {
  /** @internal How many times the caller has closed the connection. */
  closings = 0
  readonly maxBatchSize: number

  readonly #connectionUrl: string
  readonly #id = requestIds()
  readonly #listeners = new NotificationRoutes()
  readonly #pending = new Map<JsonRpcId, PendingResponse>()
  readonly #publicEndpoint: string
  readonly #rpcKey: boolean
  readonly #secrets: SentSecrets
  readonly #timeoutMs: number
  readonly #unavailableNamespace: string | undefined
  readonly #webSocket?: typeof globalThis.WebSocket
  #closed = false
  #connectPromise: Promise<void> | undefined
  /** Ends the calls that wait for the connection to open. */
  #stopConnecting: ((error: ErpcTransportError) => void) | undefined
  #socket: WebSocket | undefined

  constructor(config: WebSocketTransportConfig) {
    const implementation = config.webSocket ?? globalThis.WebSocket
    if (typeof implementation === 'function') this.#webSocket = implementation
    this.#connectionUrl = config.endpoint.toString()
    this.#publicEndpoint = publicEndpoint(config.endpoint, config.originOnly ?? false)
    this.#rpcKey = config.rpcKey ?? false
    this.maxBatchSize = config.maxBatchSize ?? 256
    // The URL has the API key, so its values include the key.
    this.#secrets = { variants: requestVariants(true, config.endpoint, config.redactionHeaders) }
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
    const connecting: Promise<void> = new Promise<void>((resolve, reject) => {
      let socket: WebSocket
      try {
        socket = new this.#webSocket!(this.#connectionUrl)
      } catch (error) {
        reject(this.#connectError(error))
        return
      }
      this.#socket = socket

      const timeout = setTimeout(() => {
        // First, because closing may bring an `error` event at once.
        reject(new ErpcTimeoutError(this.#timeoutMs))
        try {
          socket.close()
        } catch {
          // The timeout result is stable even when a custom socket rejects close.
        }
      }, this.#timeoutMs)
      this.#stopConnecting = (error) => {
        clearTimeout(timeout)
        reject(error)
      }

      socket.addEventListener(
        'open',
        () => {
          clearTimeout(timeout)
          resolve()
          // It was given up while it connected, and nothing else would end it.
          if (this.#socket !== socket) socket.close()
        },
        { once: true },
      )
      socket.addEventListener(
        'error',
        (event) => {
          clearTimeout(timeout)
          reject(this.#connectError((event as Partial<ErrorEvent>).error))
        },
        { once: true },
      )
      socket.addEventListener('message', (event: MessageEvent<unknown>) => {
        void this.#onMessage(event.data, socket)
      })
      socket.addEventListener('close', (event) => {
        // After `close`, this may arrive when the next connection is already open.
        if (this.#socket === socket) this.#disconnected(connectionClosed(event, this.#secrets))
      })
    }).catch((error: unknown) => {
      // After `close`, the next connection may already be on its way.
      if (this.#connectPromise === connecting) {
        this.#connectPromise = undefined
        this.#socket = undefined
      }
      throw error
    })
    this.#connectPromise = connecting

    return connecting
  }

  /** Node.js and browsers do not say why. A class such as that of the `ws` package does. */
  #connectError(error: unknown): ErpcTransportError {
    const message = 'Unable to connect to ERPC WebSocket'
    // `ws` gives the HTTP status of a refusal only in this text.
    const status = /^Unexpected server response: (\d{3})$/u
      .exec(String((error as Partial<Error> | null | undefined)?.message))?.[1]
    if (status === undefined) {
      return transportError(error, message, this.#rpcKey ? '; check the RPC key with an HTTP call' : '')
    }
    const advice = this.#rpcKey && status === '401' ? '; check the RPC key' : ''
    const refused = new ErpcTransportError(`${message}: HTTP ${status}${advice}`)
    return Object.assign(refused, { httpStatus: Number(status) })
  }

  close(code = 1000, reason = 'Client closed connection'): void {
    const socket = this.#socket
    this.#closed = true
    this.closings += 1
    this.#disconnected(connectionClosed())
    socket?.close(code, reason)
  }

  #disconnected(error: ErpcTransportError): void {
    this.#socket = undefined
    this.#connectPromise = undefined
    this.#stopConnecting?.(error)
    this.#stopConnecting = undefined
    for (const pending of this.#pending.values()) {
      pending.cleanup()
      pending.reject(error)
    }
    this.#pending.clear()
    this.#listeners.end(error)
  }

  /**
   * With `onEnd`, it is the listener of a subscription, and gets only the notifications with its
   * id. When the connection ends, it is removed, and `onEnd` is called with the error of the calls.
   */
  onNotification(
    listener: RpcNotificationListener,
    onEnd?: (error: ErpcTransportError) => void,
  ): () => void {
    return this.#listeners.add(listener, onEnd)
  }

  /**
   * @internal Names the id of the subscription that has this listener. If its call has failed,
   * `method` ends the id on this connection, and nobody waits for the answer.
   */
  route(listener: RpcNotificationListener, id: unknown, method: string): void {
    this.#listeners.route(listener, id, () => {
      this.#send(requestJson({ jsonrpc: '2.0', id: this.#id(), method, params: [id] }), [])
    })
  }

  async request<TResult>(
    method: string,
    params?: JsonRpcParams,
    options: RpcTransportOptions = {},
  ): Promise<TResult> {
    const socket = await this.#open()
    if (this.#socket !== socket) throw connectionClosed()
    const id = this.#id()
    const json = requestJson({ jsonrpc: '2.0', id, method, params })
    const promise = this.#waitFor<TResult>(id, method, options)
    this.#send(json, [id])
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
    checkBatchSize(calls, this.maxBatchSize)

    const socket = await this.#open()
    if (this.#socket !== socket) throw connectionClosed()
    const requests = calls.map(({ method, params }) => (
      { jsonrpc: '2.0', id: this.#id(), method, params }
    ))
    const json = requestJson(requests)
    const ids = requests.map(({ id }) => id)
    const responses = requests.map(({ id, method }) => this.#waitFor(id, method, options))
    this.#send(json, ids)
    return Promise.all(responses) as unknown as Promise<TResult>
  }

  /**
   * Resolves with the connection that this call waited for. After `close`, it is not the
   * present one any more, and the call must not use the next one.
   */
  async #open(): Promise<WebSocket> {
    const connecting = this.connect()
    const socket = this.#socket
    await connecting
    return socket!
  }

  #send(json: string, ids: readonly JsonRpcId[]): void {
    // The program has aborted these calls while the connection opened.
    if (ids.length > 0 && !this.#pending.has(ids[0]!)) return
    try {
      this.#socket?.send(json)
    } catch {
      for (const id of ids) this.#reject(id)
    }
  }

  #waitFor<TResult>(id: JsonRpcId, method: string, options: RpcTransportOptions): Promise<TResult> {
    if (!options.onResult) this.#listeners.sentByProgram(method)
    return new Promise<TResult>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (!options.onResult) this.#pending.delete(id)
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
        resolve: resolve as (value: unknown) => void,
        reject,
        cleanup,
        options,
      })
      if (options.signal?.aborted) abort()
    })
  }

  #reject(id: JsonRpcId): void {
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

  async #onMessage(data: unknown, socket: WebSocket): Promise<void> {
    const read = this.#messageText(data)
    // Only a `Blob` takes time. The connection may end right after this message.
    const text = typeof read === 'string' ? read : await read
    if (text === null) return
    // More may still arrive after `close`, and the next connection uses the same ids again.
    if (this.#socket && this.#socket !== socket) return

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
        this.#dispatch(item, socket, () => (parseExact() as readonly unknown[])[index]))
    } else {
      this.#dispatch(parsed, socket, parseExact)
    }
  }

  #messageText(data: unknown): Promise<string> | string | null {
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
  #dispatch(message: unknown, socket: WebSocket, readExact: () => unknown): void {
    if (!isRecord(message)) return
    const id = message.id
    if (typeof id === 'number' || typeof id === 'string') {
      const pending = this.#pending.get(id)
      if (!pending) return
      pending.cleanup()
      this.#pending.delete(id)
      try {
        const result = readAnswer(pending.options, () => {
          const answer = pending.options.exactIntegers
            ? readExact() as Record<string, unknown>
            : message
          throwRpcError(answer, this.#secrets)
          if (!('result' in answer)) throw new ErpcInvalidResponseError()
          return answer.result
        })
        pending.options.onResult?.(result)
        pending.resolve(result)
      } catch (error) {
        pending.reject(error)
      }
      return
    }

    if (
      message.jsonrpc === '2.0' &&
      typeof message.method === 'string' &&
      'params' in message
    ) {
      const { method, params } = message
      this.#listeners.receive({ jsonrpc: '2.0', method, params }, () => this.#socket === socket)
    }
  }
}
