import { createRpcNamespace, type RpcNamespace } from './rpc/client'
import type { EthereumSubscriptionSchema } from './rpc/ethereum'
import type { SolanaContextual } from './rpc/solana_results'
import type { SolanaConfig, SolanaEncoding } from './rpc/solana_rpc'
import type {
  SolanaLogsFilter,
  SolanaLogsNotification,
  SolanaProgramNotification,
  SolanaSignatureNotification,
  SolanaSlotNotification,
  SolanaSubscriptionOptions,
} from './rpc/solana_subscriptions'
import type { RpcMethodSpec } from './rpc/types'
import { isRecord } from './shared/values'
import {
  subscribe,
  type RpcSubscription,
  type SubscriptionListener,
} from './transport/subscription'
import type { RpcNotificationListener, WebSocketJsonRpcTransport } from './transport/websocket'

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

  /**
   * Calls `listener` for each change of the account at `address`. The notification is
   * `unknown` until you name its type: `SolanaAccountNotification`, or one of your own.
   */
  accountSubscribe<TResult = unknown>(
    address: string,
    listener: SubscriptionListener<TResult>,
    options?: Readonly<Record<string, unknown>>,
  ): Promise<RpcSubscription<number>> {
    return this.#subscribe('account', [address], listener, options)
  }

  /** Calls `listener` for each transaction that `filter` selects, with its logs. */
  logsSubscribe(
    filter: SolanaLogsFilter,
    listener: SubscriptionListener<SolanaLogsNotification>,
    options?: SolanaSubscriptionOptions,
  ): Promise<RpcSubscription<number>> {
    return this.#subscribe('logs', [filter], listener, options)
  }

  /** Calls `listener` for each change of an account that `program` owns. */
  programSubscribe(
    program: string,
    listener: SubscriptionListener<SolanaProgramNotification>,
    options?: SolanaSubscriptionOptions & {
      readonly encoding?: SolanaEncoding
      readonly filters?: readonly SolanaConfig[]
    },
  ): Promise<RpcSubscription<number>> {
    return this.#subscribe('program', [program], listener, options)
  }

  /** Calls `listener` with the number of each new root slot. */
  rootSubscribe(listener: SubscriptionListener<number>): Promise<RpcSubscription<number>> {
    return this.#subscribe('root', [], listener)
  }

  /**
   * Calls `listener` once, with the result of the transaction, and then the subscription
   * ends. With `enableReceivedNotification`, a notification whose `value` is
   * `receivedSignature` may come first.
   */
  signatureSubscribe(
    signature: string,
    listener: SubscriptionListener<SolanaSignatureNotification>,
    options?: SolanaSubscriptionOptions & { readonly enableReceivedNotification?: false },
  ): Promise<RpcSubscription<number>>
  signatureSubscribe(
    signature: string,
    listener: SubscriptionListener<
      SolanaSignatureNotification | SolanaContextual<'receivedSignature'>
    >,
    options?: SolanaSubscriptionOptions,
  ): Promise<RpcSubscription<number>>
  signatureSubscribe(
    signature: string,
    listener: SubscriptionListener<SolanaSignatureNotification>,
    options?: SolanaSubscriptionOptions,
  ): Promise<RpcSubscription<number>> {
    return this.#subscribe('signature', [signature], listener, options, ({ value }) =>
      isRecord(value),
    )
  }

  /** Calls `listener` for each slot that the node processes. */
  slotSubscribe(
    listener: SubscriptionListener<SolanaSlotNotification>,
  ): Promise<RpcSubscription<number>> {
    return this.#subscribe('slot', [], listener)
  }

  transactionSubscribe<TResult = unknown>(
    filter: Readonly<Record<string, unknown>>,
    listener: SubscriptionListener<TResult>,
    options?: Readonly<Record<string, unknown>>,
  ): Promise<RpcSubscription<number>> {
    return this.#subscribe('transaction', [filter], listener, options)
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

  #subscribe<TResult>(
    name: string,
    params: readonly unknown[],
    listener: SubscriptionListener<TResult>,
    options?: SolanaConfig,
    isLast?: (result: TResult) => boolean,
  ): Promise<RpcSubscription<number>> {
    return subscribe(
      this.#transport,
      `${name}Subscribe`,
      options === undefined ? params : [...params, options],
      `${name}Unsubscribe`,
      listener,
      isLast,
    )
  }
}
