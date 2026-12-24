import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { promisify } from 'node:util'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createErpcEthereumClient, ErpcAbortedError } from '../src'

/** The package has no types of its own. */
const ws = createRequire(import.meta.url)('ws')

/** Opens when the test says so, also after `close`. A notification comes with each answer. */
class TestSocket extends EventTarget {
  static all: TestSocket[] = []

  closed = 0
  readyState = 0
  readonly sent: string[] = []

  constructor() {
    super()
    TestSocket.all.push(this)
  }

  close(): void {
    this.closed += 1
  }

  open(): void {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  send(data: string): void {
    if (this.readyState === 0) throw new Error('not open')
    // A connection that is ending drops what comes, and says nothing.
    if (this.readyState !== 1) return
    for (const { id, params: [name] } of [JSON.parse(data)].flat()) {
      this.sent.push(name)
      setTimeout(() => {
        this.#receive({ id, result: name })
        this.#receive({ method: 'eth_subscription', params: { subscription: name, result: 'news' } })
      }, 0)
    }
  }

  #receive(message: object): void {
    const data = JSON.stringify({ jsonrpc: '2.0', ...message })
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
}

const NEVER = new AbortController().signal

/** `call` and `batch` send a request with this name, and resolve with the name or with the error. */
const start = (timeoutMs = 10_000) => {
  TestSocket.all = []
  const { subscriptions } = createErpcEthereumClient({
    apiKey: 'key', timeoutMs, webSocket: TestSocket as unknown as typeof WebSocket,
  })
  const { rpc } = subscriptions
  return {
    batch: (name: string, signal = NEVER) =>
      rpc.batch([{ method: 'eth_subscribe', params: [name] }]).send({ signal })
        .then(([result]) => result, (error: unknown) => error),
    call: (name: string, signal = NEVER) =>
      rpc.eth_subscribe(name).send({ signal }).catch((error: unknown) => error),
    close: () => subscriptions.close(),
    subscribe: (name: string, listener: () => void) => subscriptions.subscribe(name, listener),
  }
}

const CLOSED = { code: 'ERPC_TRANSPORT', message: 'ERPC WebSocket connection closed' }

describe('a client that is used again after close', () => {
  it.each([
    ['Node.js', globalThis.WebSocket],
    ['ws', ws as typeof WebSocket],
  ])('leaves no other connection at the server when it was still connecting, with %s', async (_name, webSocket) => {
    /** The requests to connect. The server accepts one when the test calls it. */
    const accept: (() => void)[] = []
    const server = createServer()
    const answering = new ws.WebSocketServer({
      server,
      verifyClient: (_info: unknown, done: (ok: boolean) => void) => { accept.push(() => done(true)) },
    })
    answering.on('connection', (socket: WebSocket) => socket.addEventListener('message', ({ data }) => {
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(data).id, result: '0x1' }))
    }))
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const url = `//127.0.0.1:${(server.address() as AddressInfo).port}`
    const { subscriptions } = createErpcEthereumClient({
      ethereumRpc: { httpUrl: `http:${url}`, webSocketUrl: `ws:${url}` }, webSocket,
    })
    const call = () => subscriptions.rpc.eth_subscribe('logs').send()
    const connections = promisify(server.getConnections.bind(server))
    const soon = <T>(read: () => T) => expect.poll(read, { timeout: 4_000 })

    const before = call().catch((error: unknown) => error)
    await soon(() => accept).toHaveLength(1)
    subscriptions.close()
    const after = call()
    await soon(() => accept).toHaveLength(2)
    const last = call()
    for (const one of accept) one()
    expect(await Promise.all([after, last])).toEqual(['0x1', '0x1'])
    expect(await before).toMatchObject(CLOSED)
    await soon(connections).toBe(1)

    subscriptions.close()
    await soon(connections).toBe(0)
    server.close()
  })

  it.each([
    ['opens', 2],
    ['says nothing more', 1],
  ])('ends the calls that wait for a connection with it, and keeps the next one when it %s', async (how, closed) => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { call, close } = start(50)
    const before = [call('before'), call('before too')]
    close()
    const after = call('after')
    const [first, second] = TestSocket.all
    // At once, and not at the time limit.
    expect(await Promise.all(before)).toMatchObject([CLOSED, CLOSED])
    if (how === 'opens') first?.open()
    const last = call('last')
    second?.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(await Promise.all([after, last])).toEqual(['after', 'last'])
    expect(TestSocket.all.map(({ sent }) => sent)).toEqual([[], ['after', 'last']])
    await vi.advanceTimersByTimeAsync(60)
    expect(first?.closed).toBe(closed)
  })

  it('still sends HTTP calls', async () => {
    const erpc = createErpcEthereumClient({
      apiKey: 'key',
      fetch: async (_url, init) =>
        Response.json({ jsonrpc: '2.0', id: JSON.parse(String(init?.body)).id, result: '0x1' }),
    })
    erpc.close()
    expect(await erpc.rpc.eth_chainId().send()).toBe('0x1')
  })

  it('ends the calls that wait for a connection which ends without an error', async () => {
    const { call } = start(50)
    const before = call('before')
    TestSocket.all[0]?.dispatchEvent(new Event('close'))
    expect(await before).toMatchObject(CLOSED)
  })

  it('ends a subscription with its connection, and keeps it out of the next one', async () => {
    const { call, close, subscribe } = start()
    const settled = () => new Promise((resolve) => { setTimeout(resolve, 5) })
    const events: string[] = []
    const before = call('before')
    close()
    const subscribed = subscribe('newHeads', () => events.push('news'))
    const [first, second] = TestSocket.all as [TestSocket, TestSocket]
    first.dispatchEvent(new Event('error'))
    await before
    second.open()
    const heads = await subscribed
    void heads.closed.then(() => events.push('ended'))
    await settled()

    // The server ends the connection, and another call comes before the `close` event.
    second.readyState = 2
    const meanwhile = call('meanwhile')
    await settled()
    second.dispatchEvent(new Event('close'))
    // The next connection gives the same id again.
    const next = subscribe('newHeads', () => {})
    TestSocket.all[2]?.open()
    await next
    await settled()
    expect(events).toEqual(['news', 'ended'])
    expect(await meanwhile).toMatchObject(CLOSED)
    expect(await heads.unsubscribe()).toBe(true)
    expect(TestSocket.all[2]?.sent).toEqual(['newHeads'])
  })

  it.each(['close', 'the time limit'])('ends a connection that opens after %s, and connects again', async (why) => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { call, close } = start(20)
    const before = call('before')
    if (why === 'close') close()
    else await vi.advanceTimersByTimeAsync(20)
    const [socket] = TestSocket.all
    expect(socket?.closed).toBe(1)
    socket?.open()
    expect(socket?.closed).toBe(2)
    await before

    const next = call('next')
    TestSocket.all[1]?.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(await next).toBe('next')
  })

  it.each(['call', 'batch'] as const)('ends a %s at once that close cut off, and does not send it', async (kind) => {
    for (const again of [false, true]) {
      for (let microtasks = 0; microtasks < 4; microtasks += 1) {
        const { close, ...send } = start()
        const zero = send.call('zero')
        TestSocket.all[0]?.open()
        await zero
        const before = send[kind]('before')
        for (let count = 0; count < microtasks; count += 1) await undefined
        close()
        const after = again ? send.call('after') : undefined
        TestSocket.all[1]?.open()
        expect(await before).toMatchObject(CLOSED)
        expect(await after).toBe(again ? 'after' : undefined)
        expect(TestSocket.all[1]?.sent).toEqual(again ? ['after'] : undefined)
      }
    }
  })

  it('brings nothing more to a subscription of before', async () => {
    const { call, close, subscribe } = start()
    let news = 0
    const subscribed = subscribe('newHeads', () => { news += 1 })
    TestSocket.all[0]?.open()
    const heads = await subscribed
    close()
    const after = call('after')
    TestSocket.all[1]?.open()
    expect(await after).toBe('after')
    await heads.closed
    expect(news).toBe(0)
  })
})

it.each(['call', 'batch'] as const)('does not send a %s that the program aborted while the connection opened', async (kind) => {
  const client = start()
  const caller = new AbortController()
  const aborted = client[kind]('aborted', caller.signal)
  const other = client.call('other')
  caller.abort()
  TestSocket.all[0]?.open()
  expect(await aborted).toBeInstanceOf(ErpcAbortedError)
  expect(await other).toBe('other')
  expect(TestSocket.all[0]?.sent).toEqual(['other'])
})
