import { createRpcNamespace, type RpcNamespace } from './rpc/client'
import type { EthereumSubscriptionSchema } from './rpc/ethereum'
import type { RpcMethodSpec } from './rpc/types'
import {
  WebSocketJsonRpcTransport,
  type RpcNotification,
  type RpcNotificationListener,
} from './transport/websocket'

export type SubscriptionId = number | string
export type SubscriptionListener<TResult> = (result: TResult) => void

interface NotificationParams {
  readonly result: unknown
  readonly subscription: SubscriptionId
}

const notificationParams = (
  notification: RpcNotification,
): NotificationParams | null => {
  if (typeof notification.params !== 'object' || notification.params === null) {
    return null
  }
  const params = notification.params as Record<string, unknown>
  if (
    (typeof params.subscription !== 'number' &&
      typeof params.subscription !== 'string') ||
    !('result' in params)
  ) {
    return null
  }
  return {
    subscription: params.subscription,
    result: params.result,
  }
}

export class RpcSubscription<TId extends SubscriptionId = SubscriptionId> {
  readonly id: TId
  /**
   * Resolves when the subscription ends: after `unsubscribe`, after `close`, or
   * when the connection is lost. Its listener is not called again.
   */
  readonly closed: Promise<void>
  readonly #unsubscribe: () => Promise<boolean>
  #closed = false
  #end = () => {}

  constructor(
    id: TId,
    unsubscribe: () => Promise<boolean>,
    closed?: Promise<void>,
  ) {
    this.id = id
    this.closed = closed ?? new Promise((resolve) => { this.#end = resolve })
    this.#unsubscribe = unsubscribe
  }

  async unsubscribe(): Promise<boolean> {
    if (this.#closed) return true
    const result = await this.#unsubscribe()
    if (result) {
      this.#closed = true
      this.#end()
    }
    return result
  }
}

/** Subscribes, and calls `listener` for each notification with the id of the answer. */
const subscribe = async <TId extends SubscriptionId, TResult>(
  transport: WebSocketJsonRpcTransport,
  method: string,
  params: readonly unknown[],
  unsubscribeMethod: string,
  listener: SubscriptionListener<TResult>,
): Promise<RpcSubscription<TId>> => {
  let id: TId | undefined
  const deliver = (notification: RpcNotification) => {
    const value = notificationParams(notification)
    if (value && value.subscription === id) listener(value.result as TResult)
  }
  let ended = false
  let resolveClosed = () => {}
  const closed = new Promise<void>((resolve) => { resolveClosed = resolve })
  // The server may send the first notifications together with its answer.
  let early: RpcNotification[] | undefined = []
  const end = () => {
    ended = true
    // Held notifications come first.
    if (!early) resolveClosed()
  }
  const removeListener = transport.onNotification((notification) => {
    if (early) early.push(notification)
    else deliver(notification)
  }, end)

  try {
    id = await transport.request<TId>(method, params)
  } catch (error) {
    removeListener()
    throw error
  }

  if (early.length === 0 && !ended) early = undefined
  // The caller has its subscription before the listener runs.
  else {
    setTimeout(() => {
      const held = early ?? []
      early = undefined
      // A listener error rejects one promise, and does not stop the next notification.
      if (!transport.closed) held.forEach(async (notification) => deliver(notification))
      if (ended) end()
    }, 0)
  }

  return new RpcSubscription(id, async () => {
    // The next connection may use this id for another subscription.
    if (ended) return true
    const result = await transport.request<boolean>(unsubscribeMethod, [id])
    if (result) {
      removeListener()
      end()
    }
    return result
  }, closed)
}

export class EthereumSubscriptions {
  readonly rpc: RpcNamespace<EthereumSubscriptionSchema>
  readonly #transport: WebSocketJsonRpcTransport

  constructor(transport: WebSocketJsonRpcTransport) {
    this.#transport = transport
    this.rpc = createRpcNamespace<EthereumSubscriptionSchema>({
      transport,
      parameterMode: 'positional',
    })
  }

  close(): void {
    this.#transport.close()
  }

  onNotification(listener: RpcNotificationListener): () => void {
    return this.#transport.onNotification(listener)
  }

  async subscribe<TResult = unknown>(
    subscription: string,
    listener: SubscriptionListener<TResult>,
    ...options: readonly unknown[]
  ): Promise<RpcSubscription<string>> {
    return subscribe(
      this.#transport,
      'eth_subscribe',
      [subscription, ...options],
      'eth_unsubscribe',
      listener,
    )
  }
}

export interface SolanaEnhancedSubscriptionSchema {
  readonly accountSubscribe: RpcMethodSpec<
    readonly [address: string, options?: Readonly<Record<string, unknown>>],
    number
  >
  readonly accountUnsubscribe: RpcMethodSpec<
    readonly [subscriptionId: number],
    boolean
  >
  readonly transactionSubscribe: RpcMethodSpec<
    readonly [
      filter: Readonly<Record<string, unknown>>,
      options?: Readonly<Record<string, unknown>>,
    ],
    number
  >
  readonly transactionUnsubscribe: RpcMethodSpec<
    readonly [subscriptionId: number],
    boolean
  >
}

export const SOLANA_ENHANCED_SUBSCRIPTION_METHODS = [
  'accountSubscribe',
  'accountUnsubscribe',
  'transactionSubscribe',
  'transactionUnsubscribe',
] as const satisfies readonly (keyof SolanaEnhancedSubscriptionSchema)[]

export class SolanaSubscriptions {
  readonly rpc: RpcNamespace<SolanaEnhancedSubscriptionSchema>
  readonly #transport: WebSocketJsonRpcTransport

  constructor(transport: WebSocketJsonRpcTransport) {
    this.#transport = transport
    this.rpc = createRpcNamespace<SolanaEnhancedSubscriptionSchema>({
      transport,
      parameterMode: 'positional',
    })
  }

  close(): void {
    this.#transport.close()
  }

  onNotification(listener: RpcNotificationListener): () => void {
    return this.#transport.onNotification(listener)
  }

  accountSubscribe<TResult = unknown>(
    address: string,
    listener: SubscriptionListener<TResult>,
    options?: Readonly<Record<string, unknown>>,
  ): Promise<RpcSubscription<number>> {
    const params = options === undefined ? [address] : [address, options]
    return subscribe<number, TResult>(
      this.#transport,
      'accountSubscribe',
      params,
      'accountUnsubscribe',
      listener,
    )
  }

  transactionSubscribe<TResult = unknown>(
    filter: Readonly<Record<string, unknown>>,
    listener: SubscriptionListener<TResult>,
    options?: Readonly<Record<string, unknown>>,
  ): Promise<RpcSubscription<number>> {
    const params = options === undefined ? [filter] : [filter, options]
    return subscribe<number, TResult>(
      this.#transport,
      'transactionSubscribe',
      params,
      'transactionUnsubscribe',
      listener,
    )
  }

  async rawSubscribe<TResult = unknown>(
    subscribeMethod: string,
    params: readonly unknown[],
    unsubscribeMethod: string,
    listener: SubscriptionListener<TResult>,
  ): Promise<RpcSubscription> {
    return subscribe(
      this.#transport,
      subscribeMethod,
      params,
      unsubscribeMethod,
      listener,
    )
  }
}
