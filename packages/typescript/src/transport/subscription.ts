// One subscription over a WebSocket, from its request until its end.

import type { ErpcTransportError } from '../errors'
import { isRecord } from '../shared/values'
import { connectionClosed } from './failure'
import { requestJson } from './request_json'
import type { RpcNotification, WebSocketJsonRpcTransport } from './websocket'

export type SubscriptionId = number | string
export type SubscriptionListener<TResult> = (result: TResult) => void

/** The `closed` of each subscription that ended with a lost connection, and why it was lost. */
const lost = new WeakMap<Promise<void>, ErpcTransportError>()

export class RpcSubscription<TId extends SubscriptionId = SubscriptionId> {
  readonly id: TId
  /**
   * Resolves when the subscription ends: after `unsubscribe`, after `close`, when the
   * connection is lost, or after the result that `signatureSubscribe` waits for. Its
   * listener is not called again.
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

  /**
   * Whether the subscription has ended because the connection was lost, and not because of
   * `unsubscribe`, of `close`, or of the result that `signatureSubscribe` waits for. It is
   * `false` until `closed` resolves.
   */
  get lost(): boolean {
    return lost.has(this.closed)
  }

  /**
   * Why the connection was lost, if `lost` is `true`: the error of the calls that waited for an
   * answer. If the server has closed the connection, it has the code and the reason.
   */
  get error(): ErpcTransportError | undefined {
    return lost.get(this.closed)
  }

  /**
   * Ends the subscription. Returns `true` and sends nothing if it has ended before, or if
   * another one of this connection has the same id, because the server would end both.
   * When the answer of the server comes after the time-out, it still ends the subscription.
   */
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

/** A subscription from its request until its end. */
interface Running {
  /** Resolves when it has left the group of its request. */
  readonly answered: Promise<void>
  readonly finish: () => void
  /** Whether its `unsubscribe` waits for the answer to an equal request. */
  waiting: boolean
}

/**
 * The running subscriptions of a connection, in groups. The key is the text of `[method,
 * params]` until the answer comes, and then that of `[id]`.
 */
const groupsOf = new WeakMap<WebSocketJsonRpcTransport, Map<string, Set<Running>>>()

/**
 * Subscribes, and calls `listener` for each notification with the id of the answer. The
 * server ends the subscription itself after a result for which `isLast` is true.
 */
export const subscribe = async <TId extends SubscriptionId, TResult>(
  transport: WebSocketJsonRpcTransport,
  method: string,
  params: readonly unknown[],
  unsubscribeMethod: string,
  listener: SubscriptionListener<TResult>,
  isLast?: (result: TResult) => boolean,
): Promise<RpcSubscription<TId>> => {
  const request = requestJson([method, params])
  const { closings } = transport
  const groups = groupsOf.get(transport) ?? new Map<string, Set<Running>>()
  groupsOf.set(transport, groups)
  let key = request
  const leave = () => {
    const group = groups.get(key)
    if (group?.delete(own) && group.size === 0) groups.delete(key)
  }
  const enter = (next: string) => {
    leave()
    key = next
    groups.set(key, (groups.get(key) ?? new Set()).add(own))
  }
  let id: TId | undefined
  let silent = false
  const deliver = ({ params }: RpcNotification) => {
    // Nothing more comes after `close`, also when the client is used again at once.
    if (silent || transport.closings !== closings) return
    if (!isRecord(params) || params.subscription !== id || !('result' in params)) return
    const result = params.result as TResult
    silent = isLast?.(result) ?? false
    if (silent) finish()
    listener(result)
  }
  let ended = false
  let finished = false
  let resolveClosed = () => {}
  const closed = new Promise<void>((resolve) => { resolveClosed = resolve })
  // The server may send the first notifications together with its answer.
  let early: RpcNotification[] | undefined = []
  let why: ErpcTransportError | undefined
  const end = (error = why) => {
    ended = true
    why = error
    leave()
    // Held notifications come first.
    if (early) return
    // Another transport may not say why.
    if (!finished && transport.closings === closings) lost.set(closed, why ?? connectionClosed())
    resolveClosed()
  }
  const receive = (notification: RpcNotification) => {
    if (early) early.push(notification)
    else deliver(notification)
  }
  const removeListener = transport.onNotification(receive, end)
  const finish = () => {
    finished = true
    removeListener()
    end()
  }

  // The next message may already be about this id.
  const onResult = (result: unknown) => {
    if (key !== request) return
    // Another transport may not know `route`, and brings the notifications of all.
    transport.route?.(receive, result, unsubscribeMethod)
    // The answer came after the call had failed.
    if (ended) return
    id = result as TId
    enter(JSON.stringify([result]))
    // One that waited for this answer was alone with its id, and ends without a request.
    const group = groups.get(key)!
    if (group.size === 2) group.forEach((one) => { if (one.waiting) one.finish() })
  }
  const fail = () => {
    finish()
    // The answer came in the same turn, but the caller does not get it.
    if (key !== request) transport.route?.(receive, id, unsubscribeMethod)
  }
  const answer = transport.request<TId>(method, params, { onResult })
  // Another transport may not know `onResult`.
  const own: Running = { answered: answer.then(onResult, fail), finish, waiting: false }
  enter(request)
  id = await answer

  let delivered: Promise<void> | undefined
  if (early.length === 0 && !ended) early = undefined
  // The caller has its subscription before the listener runs.
  else {
    delivered = new Promise((resolve) => {
      setTimeout(() => {
        const held = early ?? []
        early = undefined
        // A listener error rejects one promise, and does not stop the next notification.
        held.forEach(async (notification) => deliver(notification))
        if (ended) end()
        resolve()
      }, 0)
    })
  }

  return new RpcSubscription(id, async () => {
    // The server gives equal subscriptions one id, and one request would end them all.
    const alone = () => groups.get(key)?.size === 1
    // The answer to an equal request may be on its way.
    while (!ended && alone() && groups.has(request)) {
      const [equal] = groups.get(request)!
      own.waiting = true
      await equal!.answered
      own.waiting = false
    }
    if (!ended && !alone()) finish()
    // The next connection may use this id for another subscription.
    if (ended) {
      // Held notifications come before this returns. When the listener itself calls this while
      // it gets them, the rest do not come.
      silent = !early
      // Then the caller has ended it, although the connection was lost before.
      finished = true
      await delivered
      return true
    }
    // With `true`, the server has ended each subscription with this id. It may answer late,
    // and it may give the id to another subscription in the next message.
    const stop = (done: unknown) => {
      if (done) groups.get(key)?.forEach((one) => one.finish())
    }
    const answer = transport.request<boolean>(unsubscribeMethod, [id], { onResult: stop })
    const done = await answer.catch(() => false)
    // Another transport may not know `onResult`.
    if (!finished) stop(done)
    await delivered
    // When it ended first, the server does not know the id any more.
    return finished || answer
  }, closed)
}
