import type { ErpcTransportError } from '../errors'
import { isRecord } from '../shared/values'
import type { RpcNotification, RpcNotificationListener } from './websocket'

/** Each call that adds a listener has a number. A later one has a higher number. */
interface Numbered {
  readonly number: number
}

interface Listener extends Numbered {
  readonly call: RpcNotificationListener
}

/** The listener of a subscription, from its request until its end. */
interface Route extends Listener {
  /** From the answer on. */
  id?: unknown
  readonly onEnd: (error: ErpcTransportError) => void
}

/** What arrives while subscriptions wait for their ids, with the newest number of that moment. */
interface Early extends Numbered {
  readonly notification: RpcNotification
}

/** Starts a subscription, for example `slotSubscribe` or `eth_subscribe`. */
const SUBSCRIBES = /(?:S|_s)ubscribe$/u

/** Where the first one with this number or a higher one is, or would be. */
const position = (sorted: readonly Numbered[], number: number): number => {
  let [low, high] = [0, sorted.length]
  while (low < high) {
    const middle = (low + high) >>> 1
    if (sorted[middle]!.number < number) low = middle + 1
    else high = middle
  }
  return low
}

/**
 * Who gets a notification. It finds the listeners of its subscription by the id, so the time
 * for it does not grow with the number of subscriptions.
 */
export class NotificationRoutes {
  /** They get every notification, also of the next connection. */
  readonly #all: Listener[] = []
  readonly #routes = new Map<RpcNotificationListener, Route>()
  /** The subscriptions with an id. The server gives equal ones the same. */
  readonly #byId = new Map<unknown, Route[]>()
  /** Those that have no id yet, the oldest first. */
  readonly #waiting = new Set<Route>()
  readonly #early = new Map<unknown, Early[]>()
  /** The listeners of subscriptions whose call has failed, or that have ended. */
  readonly #removed = new WeakSet<RpcNotificationListener>()
  /** The ids that came after their call had failed, each with what ends it at the server. */
  readonly #unowned = new Map<unknown, () => void>()
  /** Whether the program has also subscribed without a listener here. Those ids are not known. */
  #hasOthers = false
  #newest = 0
  #newestAtCleanup = 0

  /** With `onEnd`, it is the listener of a subscription, and gets nothing before `route`. */
  add(listener: RpcNotificationListener, onEnd?: Route['onEnd']): () => void {
    const own = { call: listener, number: this.#newest += 1 }
    if (!onEnd) {
      const index = () => this.#all.findIndex(({ call }) => call === listener)
      if (index() === -1) this.#all.push(own)
      return () => { if (index() !== -1) this.#all.splice(index(), 1) }
    }
    const route = { ...own, onEnd }
    this.#routes.set(listener, route)
    this.#waiting.add(route)
    return () => this.#remove(route)
  }

  /** The program sends this request itself, and not for the listener of a subscription. */
  sentByProgram(method: string): void {
    if (SUBSCRIBES.test(method)) this.#hasOthers = true
  }

  /**
   * Gives the listener what has arrived with this id since `add`, and then all that comes. If the
   * listener has been removed, nobody has the id, and `unsubscribe` ends it at the server.
   */
  route(listener: RpcNotificationListener, id: unknown, unsubscribe: () => void): void {
    const route = this.#routes.get(listener)
    if (!route) {
      if (this.#removed.has(listener)) this.#unowned.set(id, unsubscribe)
      this.#endUnowned()
      return
    }
    if (!this.#waiting.has(route)) return
    const early = this.#early.get(id) ?? []
    const missed = early.slice(position(early, route.number))
    route.id = id
    const equal = this.#byId.get(id) ?? []
    equal.splice(position(equal, route.number), 0, route)
    this.#byId.set(id, equal)
    this.#stopWaiting(route)
    missed.forEach(({ notification }) => listener(notification))
  }

  /** `isPresent` says whether the connection that has brought it is still the present one. */
  receive(notification: RpcNotification, isPresent: () => boolean): void {
    const { params } = notification
    const id = isRecord(params) ? params.subscription : undefined
    // Looks for the next one each time, because a listener may add and remove others.
    for (let next = this.#from(0, id); next; next = this.#from(next.number + 1, id)) {
      try {
        next.call(notification)
      } catch (error) {
        // The program hears of it as an unhandled rejection. The others still get theirs.
        void Promise.reject(error)
      }
    }
    // A subscription that a listener has just started gets it too. When the listener has closed
    // the connection before, the next one may give the same id.
    if (this.#waiting.size === 0 || !isPresent()) return
    const early = this.#early.get(id) ?? []
    early.push({ notification, number: this.#newest })
    this.#early.set(id, early)
  }

  /** The connection has ended, and its subscriptions with it. */
  end(error: ErpcTransportError): void {
    this.#unowned.clear()
    this.#hasOthers = false
    for (const route of this.#routes.values()) {
      this.#remove(route)
      route.onEnd(error)
    }
  }

  /** The first listener for this id, with this number or a higher one. */
  #from(number: number, id: unknown): Listener | undefined {
    const forAll = this.#all[position(this.#all, number)]
    const equal = this.#byId.get(id) ?? []
    const forId = equal[position(equal, number)]
    return forAll && forId && forId.number < forAll.number ? forId : forAll ?? forId
  }

  #remove(route: Route): void {
    this.#removed.add(route.call)
    if (!this.#routes.delete(route.call) || this.#stopWaiting(route)) return
    const equal = this.#byId.get(route.id)!
    equal.splice(position(equal, route.number), 1)
    if (equal.length === 0) this.#byId.delete(route.id)
  }

  /**
   * Ends the ids that nobody has. The server gives equal subscriptions one id, and one request
   * ends them all. So nothing is sent for the id of another subscription, while one waits, or
   * when the program has others, which may have the same id.
   */
  #endUnowned(): void {
    if (this.#waiting.size > 0) return
    for (const [id, unsubscribe] of this.#unowned) {
      this.#unowned.delete(id)
      if (!this.#hasOthers && !this.#byId.has(id)) unsubscribe()
    }
  }

  /** Returns `false` if it did not wait. */
  #stopWaiting(route: Route): boolean {
    if (!this.#waiting.delete(route)) return false
    const [oldest] = this.#waiting
    if (!oldest) {
      this.#early.clear()
      this.#endUnowned()
    }
    // The rest looks at everything. It does so again only when those before the newest one of now
    // have ended, so that many at once stay fast.
    else if (oldest.number >= this.#newestAtCleanup) {
      this.#newestAtCleanup = this.#newest
      for (const [id, early] of this.#early) {
        early.splice(0, position(early, oldest.number))
        if (early.length === 0) this.#early.delete(id)
      }
    }
    return true
  }
}
