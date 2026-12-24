import { expect, it, onTestFinished, vi } from 'vitest'
import { createErpcSolanaClient, ErpcTimeoutError } from '../src'

const TIMEOUT = 10
const IDS = { account: 6, root: 7, slot: 8, vote: 9 }
type Kind = keyof typeof IDS

/** The request that ends the subscriptions of this kind. */
const endOf = (kind: Kind) => ({ method: `${kind}Unsubscribe`, params: [IDS[kind]] })

/**
 * Like a node of Solana: equal requests get one id, and one request to unsubscribe ends them
 * all. It reads and answers a request when the test says so.
 */
class Node extends EventTarget {
  static all: Node[] = []

  readyState = 0
  /** What it has not read yet. */
  readonly requests: { readonly id: number; readonly method: string; readonly params: unknown[] }[] = []
  /** The ids for which it sends notifications. */
  readonly running = new Set<unknown>()

  constructor() {
    super()
    Node.all.push(this)
    queueMicrotask(() => {
      this.readyState = 1
      this.dispatchEvent(new Event('open'))
    })
  }

  close(): void {
    this.readyState = 3
    this.dispatchEvent(new Event('close'))
  }

  send(data: string): void {
    this.requests.push(...[JSON.parse(data)].flat())
  }

  answer(error?: object): void {
    const { id, method, params } = this.requests.shift()!
    if (error) return this.#say({ error, id })
    const started = IDS[method.replace('Subscribe', '') as Kind]
    if (started) this.running.add(started)
    this.#say({ id, result: started ?? this.running.delete(params[0]) })
  }

  notify(): void {
    for (const subscription of this.running) {
      this.#say({ method: 'notification', params: { result: 'news', subscription } })
    }
  }

  #say(message: object): void {
    const data = JSON.stringify({ jsonrpc: '2.0', ...message })
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
}

const pass = (milliseconds: number) => vi.advanceTimersByTimeAsync(milliseconds)

/** `received` has the kind of each notification that the program gets. */
const start = () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  Node.all = []
  const { subscriptions } = createErpcSolanaClient({
    apiKey: 'key', timeoutMs: TIMEOUT, webSocket: Node as unknown as typeof WebSocket,
  })
  const received: Kind[] = []
  const subscribe = async (kind: Kind) => {
    const subscription = subscriptions.rawSubscribe(
      `${kind}Subscribe`, [], `${kind}Unsubscribe`, () => received.push(kind),
    )
    subscription.catch(() => {})
    await pass(0)
    return { node: Node.all.at(-1)!, subscription }
  }
  /** The time is over before the node reads the request. */
  const subscribeInVain = async (kind: Kind) => {
    const { subscription } = await subscribe(kind)
    await pass(TIMEOUT)
    await expect(subscription).rejects.toBeInstanceOf(ErpcTimeoutError)
  }
  return { received, subscribe, subscribeInVain, subscriptions }
}

it.each(['after', 'in one turn with'])('ends a subscription whose id comes %s the time-out', async (when) => {
  const { received, subscribe } = start()
  const { node, subscription } = await subscribe('slot')
  if (when === 'after') await pass(TIMEOUT)
  else vi.advanceTimersByTime(TIMEOUT)
  node.answer()
  await expect(subscription).rejects.toBeInstanceOf(ErpcTimeoutError)
  expect(node.requests).toEqual([{ id: 2, jsonrpc: '2.0', ...endOf('slot') }])
  node.answer()
  expect(node.running.size).toBe(0)

  // The connection goes on, and the id is not ended again.
  const next = await subscribe('root')
  node.answer()
  await next.subscription
  await pass(0)
  expect(node.requests).toEqual([])
  node.notify()
  expect(received).toEqual(['root'])
})

it('keeps a subscription that the program has started again before the first id comes', async () => {
  const { received, subscribe, subscribeInVain } = start()
  await subscribeInVain('slot')
  const { node, subscription } = await subscribe('slot')
  node.answer()
  node.answer()
  await subscription
  await pass(0)
  expect(node.requests).toEqual([])
  node.notify()
  expect(received).toEqual(['slot'])
})

it.each(['answer', 'error', 'time-out'])('ends nothing before the %s of another call', async (end) => {
  const { subscribe, subscribeInVain } = start()
  await subscribeInVain('slot')
  await subscribeInVain('vote')
  const { node } = await subscribe('root')
  node.answer()
  node.answer()
  await pass(0)
  expect(node.requests).toMatchObject([{ method: 'rootSubscribe' }])
  if (end === 'time-out') await pass(TIMEOUT)
  else node.answer(end === 'error' ? { code: -32000, message: 'Busy' } : undefined)
  await pass(0)
  expect(node.requests.slice(-2)).toMatchObject([endOf('slot'), endOf('vote')])
})

it('ends nothing when another subscription has the id', async () => {
  const { received, subscribe, subscribeInVain } = start()
  const { node, subscription } = await subscribe('slot')
  node.answer()
  await subscription
  await subscribeInVain('slot')
  node.answer()
  await pass(0)
  expect(node.requests).toEqual([])
  node.notify()
  expect(received).toEqual(['slot'])
})

it.each(['call', 'batch'])('ends nothing when the program has subscribed with a %s of its own', async (way) => {
  const { received, subscribeInVain, subscriptions } = start()
  subscriptions.onNotification(() => received.push('account'))
  const own = way === 'call'
    ? subscriptions.rpc.raw('eth_subscribe', ['newHeads']).send()
    : subscriptions.rpc.batch([{ method: 'accountSubscribe', params: ['address'] }]).send()
  await pass(0)
  const node = Node.all[0]!
  node.answer()
  await own
  // In a batch, the node gives this one the same id, and one request would end both.
  await subscribeInVain('account')
  node.answer()
  await pass(0)
  expect(node.requests).toEqual([])
  node.notify()
  expect(received).toEqual(['account'])
})

it('forgets an id with its connection, and opens none for it', async () => {
  const { subscribe, subscribeInVain } = start()
  await subscribeInVain('slot')
  const { node } = await subscribe('root')
  node.answer()
  node.close()
  await pass(TIMEOUT)
  expect(Node.all).toEqual([node])
  const next = await subscribe('root')
  next.node.answer()
  await pass(0)
  expect(next.node.requests).toEqual([])
})
