import { describe, expect, it } from 'vitest'
import {
  createErpcSolanaClient,
  ErpcJsonRpcError,
  ErpcTimeoutError,
  SolanaSubscriptions,
  type RpcSubscription,
} from '../src'
import fixture from '../../../registry/fixtures/solana-subscription-cases.json'

type Request = { id: number; method: string; params: unknown[] }
type Case = {
  caseId: string
  subscribe: string
  unsubscribe: string
  call: { filter?: 'all'; options?: Record<string, unknown>; program?: string; signature?: string }
  params: unknown[]
  notifications: unknown[]
  delivered: number
  ends?: boolean
}

const cases = fixture.cases as unknown as Case[]
const RESULT = { context: { slot: 1 }, value: { err: null } }

const call = (
  subscriptions: SolanaSubscriptions,
  { subscribe, call: { filter, options, program, signature } }: Case,
  listener: (...received: unknown[]) => void,
): Promise<RpcSubscription<number>> => {
  switch (subscribe) {
    case 'slotSubscribe': return subscriptions.slotSubscribe(listener)
    case 'rootSubscribe': return subscriptions.rootSubscribe(listener)
    case 'logsSubscribe': return subscriptions.logsSubscribe(filter!, listener, options)
    case 'programSubscribe': return subscriptions.programSubscribe(program!, listener, options)
    default: return subscriptions.signatureSubscribe(signature!, listener, options)
  }
}

const REFUSAL = { error: { code: -32602, message: 'Invalid subscription id.' } }

/**
 * A node that ends a signature subscription after its result, and then refuses its id. It
 * gives equal subscriptions one id, except for slots.
 */
const connect = ({ withAnswer = [], beforeUnsubscribe, refusal = REFUSAL, unsubscribed = true }: {
  /** The notifications that arrive together with the answer. */
  withAnswer?: readonly unknown[]
  beforeUnsubscribe?: () => void
  /** The answer to an unsubscribe with an id that the node does not know. */
  refusal?: object
  /** The answer to an unsubscribe with an id that the node knows. */
  unsubscribed?: boolean
} = {}) => {
  const sent: Omit<Request, 'id'>[] = []
  const known = new Map<number, string>()
  /** What the node does with the next requests to subscribe, in place of giving an id. */
  const instead: ((id: number) => void)[] = []
  let connections = 0
  let nextId = 40
  let socket!: EventTarget & { close(): void }
  const emit = (message: object) => socket.dispatchEvent(
    new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', ...message }) }),
  )
  const notify = (subscription: number, result: unknown) => {
    emit({ method: 'notification', params: { result, subscription } })
    const ends = typeof (result as { value?: unknown }).value === 'object'
    if (ends && known.get(subscription)?.includes('signature')) known.delete(subscription)
  }
  class Socket extends EventTarget {
    readyState = 1
    constructor() {
      super()
      socket = this
      connections += 1
      queueMicrotask(() => this.dispatchEvent(new Event('open')))
    }
    close(): void {
      this.readyState = 3
      this.dispatchEvent(new Event('close'))
    }
    send(data: string): void {
      const { id, method, params } = JSON.parse(data) as Request
      sent.push({ method, params })
      queueMicrotask(() => {
        if (method.endsWith('Unsubscribe')) {
          beforeUnsubscribe?.()
          if (known.delete(params[0] as number)) emit({ id, result: unsubscribed })
          else emit({ id, ...refusal })
          return
        }
        const other = instead.shift()
        if (other) return other(id)
        const request = JSON.stringify([method, params])
        const equal = [...known].find(([, one]) => one === request && method !== 'slotSubscribe')
        const subscription = equal?.[0] ?? ++nextId
        known.set(subscription, request)
        emit({ id, result: subscription })
        for (const result of withAnswer) notify(subscription, result)
      })
    }
  }
  const { subscriptions } = createErpcSolanaClient({
    apiKey: 'key',
    webSocket: Socket as unknown as typeof WebSocket,
  })
  return {
    connections: () => connections, emit, instead, known, lose: () => socket.close(), notify, sent, subscriptions,
  }
}

const later = () => new Promise((resolve) => { setTimeout(resolve, 5) })
const hasEnded = (subscription: RpcSubscription) =>
  Promise.race([subscription.closed.then(() => true), later().then(() => false)])

describe.each([
  ['after the answer', false],
  ['together with the answer', true],
])('a named subscription whose notifications arrive %s', (_when, together) => {
  it.each(cases.map((one) => [one.caseId, one] as const))('%s', async (_id, one) => {
    const { notify, sent, subscriptions } = connect({ withAnswer: together ? one.notifications : [] })
    const received: unknown[][] = []
    const subscription = await call(subscriptions, one, (...given) => received.push(given))
    if (!together) for (const result of one.notifications) notify(subscription.id, result)

    expect(await hasEnded(subscription)).toBe(one.ends === true)
    expect(received).toEqual(one.notifications.slice(0, one.delivered).map((result) => [result]))
    expect(await subscription.unsubscribe()).toBe(true)
    expect(sent).toEqual([
      { method: one.subscribe, params: one.params },
      ...(one.ends ? [] : [{ method: one.unsubscribe, params: [subscription.id] }]),
    ])

    await subscription.closed
    notify(subscription.id, one.notifications[0])
    await later()
    expect(received).toHaveLength(one.delivered)
  })
})

describe('signatureSubscribe', () => {
  it('sends nothing when the listener unsubscribes from the result', async () => {
    const { notify, sent, subscriptions } = connect()
    const answers: Promise<boolean>[] = []
    const subscription = await subscriptions.signatureSubscribe('signature', () => {
      answers.push(subscription.unsubscribe())
    })
    notify(subscription.id, RESULT)
    await subscription.closed
    expect(await Promise.all(answers)).toEqual([true])
    expect(sent).toHaveLength(1)
  })

  it('unsubscribes without an error when the result arrives before the answer', async () => {
    const received: unknown[] = []
    const node = connect({ beforeUnsubscribe: () => node.notify(subscription.id, RESULT) })
    const subscription: RpcSubscription<number> =
      await node.subscriptions.signatureSubscribe('signature', (result) => received.push(result))
    expect(await subscription.unsubscribe()).toBe(true)
    expect(received).toEqual([RESULT])
  })

  it.each([
    ['an error', REFUSAL],
    ['false', { result: false }],
  ])('has unsubscribed when the result came together with the answer, and then %s', async (_, refusal) => {
    const { sent, subscriptions } = connect({ refusal, withAnswer: [RESULT] })
    const received: unknown[] = []
    const subscription = await subscriptions.signatureSubscribe('signature', (result) => received.push(result))
    // The node has ended the subscription, and its refusal arrives before the listener runs.
    expect(await subscription.unsubscribe()).toBe(true)
    expect(sent.at(-1)).toEqual({ method: 'signatureUnsubscribe', params: [subscription.id] })
    expect(received).toEqual([RESULT])
  })

  it('leaves the other subscriptions of the connection alone', async () => {
    const { notify, subscriptions } = connect()
    const slots: unknown[] = []
    const slot = await subscriptions.slotSubscribe((update) => slots.push(update.slot))
    const signature = await subscriptions.signatureSubscribe('signature', () => {})
    notify(signature.id, RESULT)
    notify(slot.id, { parent: 1, root: 0, slot: 2 })
    expect(await hasEnded(signature)).toBe(true)
    expect(await hasEnded(slot)).toBe(false)
    expect(slots).toEqual([2])
    subscriptions.close()
    expect(await hasEnded(slot)).toBe(true)
  })

  it('ends without a result when the connection is lost', async () => {
    const { lose, sent, subscriptions } = connect()
    const received: unknown[] = []
    const subscription = await subscriptions.signatureSubscribe('signature', (result) => received.push(result))
    lose()
    expect(await hasEnded(subscription)).toBe(true)
    expect(await subscription.unsubscribe()).toBe(true)
    expect(received).toEqual([])
    expect(sent).toHaveLength(1)
  })
})

describe('two subscriptions with one id', () => {
  it('end one by one', async () => {
    const { known, notify, sent, subscriptions } = connect()
    const received: string[] = []
    const first = await subscriptions.rootSubscribe(() => received.push('first'))
    const second = await subscriptions.rootSubscribe(() => received.push('second'))
    expect(second.id).toBe(first.id)

    expect(await first.unsubscribe()).toBe(true)
    expect(await hasEnded(first)).toBe(true)
    expect(known.has(second.id)).toBe(true)
    notify(second.id, 7)
    await later()
    expect(received).toEqual(['second'])

    expect(await second.unsubscribe()).toBe(true)
    expect(known.has(second.id)).toBe(false)
    expect(sent).toHaveLength(3)
  })

  it('end one by one also when the answer for the second is on its way', async () => {
    const { known, subscriptions } = connect()
    const first = await subscriptions.logsSubscribe('all', () => {})
    const starting = subscriptions.logsSubscribe('all', () => {})
    expect(await first.unsubscribe()).toBe(true)
    expect(await hasEnded(first)).toBe(true)
    const second = await starting
    expect(await hasEnded(second)).toBe(false)
    expect(known.has(second.id)).toBe(true)
  })

  it('end on the server when both end at the same time', async () => {
    const { known, sent, subscriptions } = connect()
    const both = [await subscriptions.rootSubscribe(() => {}), await subscriptions.rootSubscribe(() => {})]
    expect(await Promise.all(both.map((one) => one.unsubscribe()))).toEqual([true, true])
    expect(known.size).toBe(0)
    expect(sent).toHaveLength(3)
  })

  it('end without an error when the server refuses the second', async () => {
    const { emit, instead, known, subscriptions } = connect()
    const first = await subscriptions.rootSubscribe(() => {})
    instead.push((id) => emit({ id, ...REFUSAL }))
    const second = subscriptions.rootSubscribe(() => {})
    expect(await Promise.allSettled([first.unsubscribe(), second]))
      .toMatchObject([{ value: true }, { status: 'rejected' }])
    expect(known.size).toBe(0)
  })

  it('end without waiting for the answer to a third', async () => {
    const { instead, subscriptions } = connect()
    const first = await subscriptions.rootSubscribe(() => {})
    await subscriptions.rootSubscribe(() => {})
    instead.push(() => {})
    const third = subscriptions.rootSubscribe(() => {})
    expect(await Promise.race([first.unsubscribe(), later()])).toBe(true)
    subscriptions.close()
    await expect(third).rejects.toThrow('closed')
  })
})

it('unsubscribes without an error when it is called twice at the same time', async () => {
  const { subscriptions } = connect()
  const subscription = await subscriptions.slotSubscribe(() => {})
  expect(await Promise.all([subscription.unsubscribe(), subscription.unsubscribe()])).toEqual([true, true])
})

it.each<[string, (node: ReturnType<typeof connect>, one: RpcSubscription) => unknown]>([
  ['unsubscribe', (_node, one) => one.unsubscribe()],
  ['the result', ({ notify }, { id }) => notify(id as number, RESULT)],
  ['close', ({ subscriptions }) => subscriptions.close()],
  ['a lost connection', ({ lose }) => lose()],
])('sends nothing and opens no connection for an unsubscribe after %s', async (_when, end) => {
  const node = connect()
  const subscription = await node.subscriptions.signatureSubscribe('signature', () => {})
  await end(node, subscription)
  await subscription.closed
  const requests = node.sent.length
  expect(await subscription.unsubscribe()).toBe(true)
  expect(node.sent).toHaveLength(requests)
  expect(node.connections()).toBe(1)
})

it('sends the names and the parameters of accountSubscribe and transactionSubscribe', async () => {
  const { sent, subscriptions } = connect()
  const [filter, options] = [{ vote: false }, { commitment: 'confirmed' }]
  for (const subscription of [
    await subscriptions.accountSubscribe('address', () => {}),
    await subscriptions.accountSubscribe('address', () => {}, options),
    await subscriptions.transactionSubscribe(filter, () => {}),
    await subscriptions.transactionSubscribe(filter, () => {}, options),
  ]) await subscription.unsubscribe()
  expect(sent).toEqual([
    { method: 'accountSubscribe', params: ['address'] },
    { method: 'accountSubscribe', params: ['address', options] },
    { method: 'transactionSubscribe', params: [filter] },
    { method: 'transactionSubscribe', params: [filter, options] },
    { method: 'accountUnsubscribe', params: [41] },
    { method: 'accountUnsubscribe', params: [42] },
    { method: 'transactionUnsubscribe', params: [43] },
    { method: 'transactionUnsubscribe', params: [44] },
  ])
})

it('gives a listener only the notifications that have a result', async () => {
  const { emit, notify, subscriptions } = connect()
  const received: unknown[] = []
  const { id } = await subscriptions.rootSubscribe((root) => received.push(root))
  emit({ method: 'rootNotification', params: { subscription: id } })
  notify(id, 7)
  await later()
  expect(received).toEqual([7])
})

it('keeps no listener of a subscription that fails', async () => {
  const listeners = new Set<unknown>()
  const subscriptions = new SolanaSubscriptions({
    onNotification: (listener: unknown) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    request: () => Promise.reject(new ErpcTimeoutError(1)),
  } as never)
  await expect(subscriptions.slotSubscribe(() => {})).rejects.toBeInstanceOf(ErpcTimeoutError)
  expect(listeners.size).toBe(0)
})

it('goes on when the server answers an unsubscribe with false', async () => {
  const { notify, subscriptions } = connect({ unsubscribed: false })
  const received: unknown[] = []
  const subscription = await subscriptions.rootSubscribe((root) => received.push(root))
  expect(await subscription.unsubscribe()).toBe(false)
  notify(subscription.id, 7)
  expect(await hasEnded(subscription)).toBe(false)
  expect(received).toEqual([7])
})

it('gives the error of the server when it refuses to unsubscribe from a running subscription', async () => {
  const { known, subscriptions } = connect()
  for (const subscription of [
    await subscriptions.slotSubscribe(() => {}),
    await subscriptions.signatureSubscribe('signature', () => {}),
  ]) {
    known.clear()
    await expect(subscription.unsubscribe()).rejects.toBeInstanceOf(ErpcJsonRpcError)
  }
})
