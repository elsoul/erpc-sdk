import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createErpcSolanaClient, ErpcTimeoutError, EthereumSubscriptions } from '../src'

type Message = Readonly<Record<string, unknown>>

/** Its messages come when the test says so, and several may come in one turn. */
class TestSocket extends EventTarget {
  static last: TestSocket

  readyState = 0
  readonly sent: { readonly id: number; readonly method: string }[] = []

  constructor() {
    super()
    TestSocket.last = this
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
    this.sent.push(JSON.parse(data))
  }

  receive(...messages: readonly Message[]): void {
    for (const message of messages) {
      const data = JSON.stringify({ jsonrpc: '2.0', ...message })
      this.dispatchEvent(new MessageEvent('message', { data }))
    }
  }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const settled = (milliseconds = 5) => vi.advanceTimersByTimeAsync(milliseconds)
const root = (result: number) => ({ method: 'rootNotification', params: { result, subscription: 7 } })
/** The result of a transaction. After it, the server ends the subscription. */
const last = (subscription: number) => (
  { method: 'signatureNotification', params: { result: { value: { err: null } }, subscription } }
)

/** `events` has what the listeners get, and when the subscriptions end or are lost. */
const start = (timeoutMs = 10_000) => {
  const { close, subscriptions } = createErpcSolanaClient({
    apiKey: 'key', timeoutMs, webSocket: TestSocket as unknown as typeof WebSocket,
  })
  const events: string[] = []
  /** Returns the subscription, which has no answer yet, and the id of its request. */
  const subscribe = async (name: string, method: 'root' | 'signature' = 'root', react = () => {}) => {
    const listener = (result: unknown) => {
      events.push(`${name} ${JSON.stringify(result)}`)
      react()
    }
    const subscription = method === 'root'
      ? subscriptions.rootSubscribe(listener)
      : subscriptions.signatureSubscribe('signature', listener)
    subscription.then(async (one) => {
      await one.closed
      events.push(`${name} ${one.lost ? 'lost' : 'ended'}`)
    }, () => events.push(`${name} failed`))
    await settled()
    return { id: TestSocket.last.sent.at(-1)?.id, subscription }
  }
  return { close, events, subscribe, subscriptions }
}

/**
 * Two equal subscriptions. The first one has the id 7, and has asked the server to end it.
 * Neither that request nor the second subscription has an answer.
 */
const begin = async (timeoutMs?: number) => {
  const { close, events, subscribe } = start(timeoutMs)
  const { id, subscription } = await subscribe('first')
  const socket = TestSocket.last
  socket.receive({ id, result: 7 })
  const first = await subscription
  const ending = first.unsubscribe().catch((error: unknown) => error)
  await settled()
  const unsubscribe = socket.sent.at(-1)?.id
  if (timeoutMs !== undefined) {
    await settled(timeoutMs)
    expect(await ending).toBeInstanceOf(ErpcTimeoutError)
  }
  const second = await subscribe('second')
  return { close, ending, events, first, second, socket, subscribe, unsubscribe }
}

describe('messages that arrive in one turn', () => {
  it.each([
    ['in time', undefined],
    ['after the time-out', 20],
  ])('keeps a subscription that gets an id which the server ended just before, %s', async (when, timeoutMs) => {
    const { close, ending, events, second, socket, unsubscribe } = await begin(timeoutMs)
    socket.receive({ id: unsubscribe, result: true }, { id: second.id, result: 7 }, root(1))
    await settled()
    if (when === 'in time') expect(await ending).toBe(true)
    socket.receive(root(2))
    await settled()
    expect(events).toEqual(['first ended', 'second 1', 'second 2'])
    close()
  })

  it('ends a subscription that gets its id just before the server ends this id', async () => {
    const { close, events, second, socket, unsubscribe } = await begin(20)
    socket.receive({ id: second.id, result: 7 }, root(1), { id: unsubscribe, result: true })
    await settled()
    expect(events).toEqual(['first 1', 'first ended', 'second 1', 'second ended'])
    expect(socket.sent).toHaveLength(3)
    close()
  })

  it('returns true from unsubscribe when the server has ended the id for an equal one', async () => {
    const { close, first, second, socket, unsubscribe } = await begin(20)
    socket.receive({ id: second.id, result: 7 })
    // This sends nothing, because the second one has the same id.
    expect(await first.unsubscribe()).toBe(true)
    const ending = (await second.subscription).unsubscribe()
    await settled()
    const error = { code: -32602, message: 'Invalid subscription id.' }
    socket.receive({ id: unsubscribe, result: true }, { id: socket.sent.at(-1)?.id, error })
    expect(await ending).toBe(true)
    expect(socket.sent.map(({ method }) => method)).toEqual([
      'rootSubscribe', 'rootUnsubscribe', 'rootSubscribe', 'rootUnsubscribe',
    ])
    close()
  })

  it('ends a subscription with the answer that its unsubscribe waits for', async () => {
    const { ending, events, first, second, socket } = await begin()
    const waiting = first.unsubscribe()
    socket.receive({ id: second.id, result: 7 }, root(1))
    socket.close()
    expect(await Promise.all([ending, waiting])).toEqual([true, true])
    await settled()
    expect(events).toEqual(['first ended', 'second 1', 'second lost'])
  })

  it('keeps a subscription whose unsubscribe waited for such an answer and then failed', async () => {
    const { close, events, first, socket, subscribe } = await begin(20)
    const failing = expect(first.unsubscribe()).rejects.toBeInstanceOf(ErpcTimeoutError)
    await settled(40)
    await failing
    const { id } = await subscribe('third')
    socket.receive({ id, result: 7 }, root(1))
    await settled()
    expect(events).toEqual(['second failed', 'first 1', 'third 1'])
    close()
  })

  it('gives a listener nothing after the last result', async () => {
    const { close, events, subscribe } = start()
    const { id } = await subscribe('one', 'signature')
    TestSocket.last.receive({ id, result: 7 }, last(7), last(7))
    await settled()
    expect(events).toEqual(['one {"value":{"err":null}}', 'one ended'])
    close()
  })

  it.each([
    ['unsubscribe', ['first 1', 'first 2', 'second 1', 'second ended']],
    ['unsubscribe on a lost connection', ['first 1', 'first 2', 'first lost', 'second 1', 'second ended']],
    ['close', ['first 1', 'first 2', 'second 1', 'first ended', 'second ended']],
  ])('gives a listener nothing after it has called %s itself', async (call, expected) => {
    const { close, events, subscribe } = start()
    const first = await subscribe('first')
    const second = await subscribe('second', 'root', () => {
      if (call === 'close') close()
      else void subscription.unsubscribe()
    })
    TestSocket.last.receive(
      { id: first.id, result: 7 }, { id: second.id, result: 7 }, root(1), root(2),
    )
    if (call.includes('lost')) TestSocket.last.close()
    const subscription = await second.subscription
    await settled()
    expect(events).toEqual(expected)
    close()
  })

  it.each([
    'when the server answers at once',
    'with the id of an equal one',
    'while an equal one starts',
  ])('does not call a listener after its unsubscribe has returned, %s', async (when) => {
    const { close, events, subscribe } = start()
    const { id, subscription } = await subscribe('one')
    const socket = TestSocket.last
    const equal = when.includes('equal') ? await subscribe('equal') : undefined
    if (when.startsWith('with')) socket.receive({ id: equal?.id, result: 7 })
    else if (!equal) socket.send = (data) => socket.receive({ id: JSON.parse(data).id, result: true })
    socket.receive({ id, result: 7 }, root(1))
    void (await subscription).unsubscribe().then((result) => events.push(`returned ${result}`))
    if (when.startsWith('while')) socket.receive({ id: equal?.id, result: 7 })
    await settled()
    expect(events.filter((event) => !event.startsWith('equal'))).toEqual(['one 1', 'one ended', 'returned true'])
    close()
  })

  it.each([
    ['a subscription', 'on this connection', ['second 1', 'second 2']],
    ['a subscription', 'after it has closed this connection', ['second 2']],
    ['all notifications', 'on this connection', ['second 1', 'second 2']],
    ['all notifications', 'after it has closed this connection', ['second 2']],
    ['all notifications', 'when this connection was closed before', ['second 2']],
  ])('gives a subscription that the listener of %s starts what its connection brings, %s', async (whose, when, expected) => {
    const { close, events, subscribe, subscriptions } = start()
    let starting: ReturnType<typeof subscribe> | undefined
    const react = () => {
      if (starting) return
      if (when.startsWith('after')) close()
      starting = subscribe('second')
    }
    if (whose === 'all notifications') subscriptions.onNotification(react)
    const { id } = await subscribe('first', 'root', whose === 'a subscription' ? react : undefined)
    const socket = TestSocket.last
    socket.receive({ id, result: 7 })
    await settled()
    if (when.startsWith('when')) close()
    socket.receive(root(1))
    // Each connection gives the id 7.
    const second = await starting
    TestSocket.last.receive({ id: second?.id, result: 7 }, root(2))
    await settled()
    expect(events.filter((event) => event.startsWith('second'))).toEqual(expected)
    close()
  })

  it('counts the last messages of a connection that ends right after them', async () => {
    const { events, subscribe } = start()
    const running = await subscribe('running', 'signature')
    const socket = TestSocket.last
    socket.receive({ id: running.id, result: 7 })
    await running.subscription
    const starting = await subscribe('starting', 'signature')
    socket.receive(last(7), { id: starting.id, result: 8 }, last(8))
    socket.close()
    await settled()
    expect(events).toEqual([
      'running {"value":{"err":null}}', 'running ended', 'starting {"value":{"err":null}}', 'starting ended',
    ])

    const { ending, socket: next, unsubscribe } = await begin()
    next.receive({ id: unsubscribe, result: true })
    next.close()
    expect(await ending).toBe(true)
  })
})

it.each(['lost', 'ended'])('says that a subscription has %s with its connection', async (how) => {
  const { close, events, subscribe } = start()
  const { id, subscription } = await subscribe('one')
  TestSocket.last.receive({ id, result: 7 }, root(1))
  await settled()
  const one = await subscription
  expect(one.lost).toBe(false)
  if (how === 'lost') TestSocket.last.close()
  else close()
  await settled()
  expect(events).toEqual(['one 1', `one ${how}`])
  // What the program does later changes nothing.
  expect(await one.unsubscribe()).toBe(true)
  close()
  expect(one.lost).toBe(how === 'lost')
})

it('calls the listeners in the order in which the program has added them', async () => {
  const { close, events, subscribe, subscriptions } = start()
  const first = await subscribe('first')
  subscriptions.onNotification(() => events.push('all'))
  const second = await subscribe('second')
  // The server may answer in another order.
  TestSocket.last.receive({ id: second.id, result: 7 }, { id: first.id, result: 7 })
  await settled()
  TestSocket.last.receive(root(1))
  expect(events).toEqual(['first 1', 'all', 'second 1'])
  close()
})

it('gives the others a notification for which one listener fails', async () => {
  const errors: unknown[] = []
  const handlers = process.rawListeners('unhandledRejection') as NodeJS.UnhandledRejectionListener[]
  process.removeAllListeners('unhandledRejection').on('unhandledRejection', (error) => errors.push(error))
  onTestFinished(() => {
    process.removeAllListeners('unhandledRejection')
    for (const handler of handlers) process.on('unhandledRejection', handler)
  })
  const { close, events, subscribe, subscriptions } = start()
  const error = new Error('of a listener')
  subscriptions.onNotification(() => { throw error })
  const { id } = await subscribe('one', 'root', () => { throw error })
  subscriptions.onNotification(() => events.push('all'))
  TestSocket.last.receive({ id, result: 7 })
  await settled()
  TestSocket.last.receive(root(1), root(2))
  await settled()
  expect(events).toEqual(['one 1', 'all', 'one 2', 'all'])
  expect(errors).toEqual([error, error, error, error])
  close()
})

it('does not count a subscription whose answer comes after the time-out', async () => {
  const { close, subscribe } = start(20)
  const late = await subscribe('late')
  await settled(20)
  await expect(late.subscription).rejects.toBeInstanceOf(ErpcTimeoutError)
  const socket = TestSocket.last
  socket.receive({ id: late.id, result: 7 })

  const next = await subscribe('next')
  socket.receive({ id: next.id, result: 7 })
  const ending = (await next.subscription).unsubscribe()
  await settled()
  const request = socket.sent.at(-1)
  expect(request?.method).toBe('rootUnsubscribe')
  socket.receive({ id: request?.id, result: true })
  expect(await ending).toBe(true)
  close()
})

it('works with a transport that knows only the request and the notifications', async () => {
  const listeners = new Set<(notification: object) => void>()
  const subscriptions = new EthereumSubscriptions({
    onNotification: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    request: async (method: string) => method === 'eth_unsubscribe' || '0x1',
  } as never)
  const received: unknown[] = []
  const subscription = await subscriptions.subscribe('newHeads', (head) => received.push(head))
  for (const id of ['0x2', '0x1']) {
    for (const listener of listeners) listener({ params: { result: `of ${id}`, subscription: id } })
  }
  expect(received).toEqual(['of 0x1'])
  expect(await subscription.unsubscribe()).toBe(true)
  await subscription.closed
  expect(listeners.size).toBe(0)
}, 1_000)
