import { describe, expect, it } from 'vitest'
import { createErpcClient, ErpcTimeoutError, RpcSubscription } from '../src'

const notification = (result: unknown) => JSON.stringify({
  jsonrpc: '2.0',
  method: 'eth_subscription',
  params: { subscription: 'sub-1', result },
})

class MockWebSocket extends EventTarget {
  static readonly instances: MockWebSocket[] = []

  readonly url: string
  readyState = 0
  sent: unknown[] = []

  constructor(url: string | URL) {
    super()
    this.url = String(url)
    MockWebSocket.instances.push(this)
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
    const request = JSON.parse(data) as {
      readonly id: number
      readonly method: string
    }
    this.sent.push(request)
    const result = request.method.endsWith('unsubscribe') ? true : 'sub-1'
    queueMicrotask(() => {
      this.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }),
        }),
      )
    })
  }

  notify(result: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: notification(result) }))
  }
}

/** Its close event comes later, as in a browser. */
class SlowCloseWebSocket extends MockWebSocket {
  override close(): void {
    this.readyState = 2
  }
}

describe('WebSocket subscriptions', () => {
  it('ends the subscriptions of a lost connection and keeps them apart from the next one', async () => {
    MockWebSocket.instances.length = 0
    const { ethereum, close } = createErpcClient({
      apiKey: 'key',
      webSocket: MockWebSocket as unknown as typeof WebSocket,
    })
    const received: unknown[] = []
    const first = await ethereum.subscriptions.subscribe('newHeads', (head) => received.push(['first', head]))
    MockWebSocket.instances[0]?.close()
    await first.closed

    const second = await ethereum.subscriptions.subscribe('newHeads', (head) => received.push(['second', head]))
    const socket = MockWebSocket.instances[1]
    socket?.notify('head')
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    expect(received).toEqual([['second', 'head']])
    expect(await first.unsubscribe()).toBe(true)
    expect(socket?.sent).toHaveLength(1)

    await second.unsubscribe()
    await second.closed
    close()
  })

  it('keeps what a closed connection still brings away from the next one', async () => {
    MockWebSocket.instances.length = 0
    const { ethereum: { subscriptions }, close } = createErpcClient({
      apiKey: 'key',
      webSocket: SlowCloseWebSocket as unknown as typeof WebSocket,
    })
    const all: unknown[] = []
    const received: unknown[] = []
    subscriptions.onNotification(({ params }) => all.push((params as { result: unknown }).result))
    let read = (_text: string) => {}
    const text = () => new Promise<string>((resolve) => { read = resolve })
    /** A binary message. Its text is read when the test calls `read`. */
    const binary = () => new MessageEvent('message', { data: Object.assign(new Blob(), { text }) })
    const settled = () => new Promise((resolve) => { setTimeout(resolve, 5) })

    await subscriptions.subscribe('newHeads', () => {})
    const [first] = MockWebSocket.instances
    first?.dispatchEvent(binary())
    close()
    // The next one has the same id. Until its answer comes, any notification may be for it.
    const next = subscriptions.subscribe('logs', (log) => received.push(log))
    read(notification('arrived before close, read after it'))
    // The `ws` package still brings what comes after `close`.
    first?.notify('arrived after close')
    await next
    const second = MockWebSocket.instances[1]
    second?.notify('its own')
    await settled()
    expect(received).toEqual(['its own'])

    // With no next connection, a listener for all still gets what came before the loss.
    second?.dispatchEvent(binary())
    second?.dispatchEvent(new Event('close'))
    read(notification('the last'))
    await settled()
    expect(all).toEqual(['its own', 'the last'])
  })

  it('delivers the held notifications before a subscription ends with its connection', async () => {
    class LastWordsWebSocket extends MockWebSocket {
      override send(data: string): void {
        super.send(data)
        queueMicrotask(() => {
          this.notify('last')
          queueMicrotask(() => this.close())
        })
      }
    }
    const { ethereum } = createErpcClient({
      apiKey: 'key',
      webSocket: LastWordsWebSocket as unknown as typeof WebSocket,
    })
    const events: unknown[] = []
    const heads = await ethereum.subscriptions.subscribe('newHeads', (head) => events.push(head))
    await heads.closed.then(() => events.push('closed'))
    expect(events).toEqual(['last', 'closed'])
  })

  it('rejects a call at once when the client is closed right after it', async () => {
    const { ethereum, close } = createErpcClient({
      apiKey: 'key',
      webSocket: SlowCloseWebSocket as unknown as typeof WebSocket,
    })
    const heads = await ethereum.subscriptions.subscribe('newHeads', () => {})
    const started = performance.now()
    const calls = [heads.unsubscribe(), ethereum.subscriptions.rpc.eth_subscribe('logs').send()]
    close()
    for (const call of await Promise.allSettled(calls)) {
      expect(call).toMatchObject({ status: 'rejected', reason: { name: 'ErpcTransportError' } })
    }
    expect(performance.now() - started).toBeLessThan(5_000)
  })

  it.each([
    ['in time', 10_000],
    ['after the time-out', 20],
  ])('ends what the server ends when it answers unsubscribe %s', async (when, timeoutMs) => {
    MockWebSocket.instances.length = 0
    let answer: (() => void) | undefined
    /** The answer to the first request to unsubscribe waits. */
    class LateWebSocket extends MockWebSocket {
      override send(data: string): void {
        const send = () => super.send(data)
        if (answer || !data.includes('eth_unsubscribe')) send()
        else answer = send
      }
    }
    const { ethereum, close } = createErpcClient({
      apiKey: 'key', timeoutMs, webSocket: LateWebSocket as unknown as typeof WebSocket,
    })
    const subscribe = () => ethereum.subscriptions.subscribe('newHeads', () => {})
    const first = await subscribe()
    const ending = first.unsubscribe().catch((error: unknown) => error)
    if (when !== 'in time') expect(await ending).toBeInstanceOf(ErpcTimeoutError)
    // The server still knows the id, and gives it to an equal subscription.
    const second = await subscribe()
    answer?.()
    await Promise.all([first.closed, second.closed])
    if (when === 'in time') expect(await ending).toBe(true)
    expect([await first.unsubscribe(), await second.unsubscribe()]).toEqual([true, true])

    // Neither of them counts for the next one with this id.
    expect(await (await subscribe()).unsubscribe()).toBe(true)
    expect(MockWebSocket.instances[0]?.sent).toMatchObject([
      'eth_subscribe', 'eth_subscribe', 'eth_unsubscribe', 'eth_subscribe', 'eth_unsubscribe',
    ].map((method) => ({ method })))
    close()
  }, 1_000)

  it('ends a subscription of your own after unsubscribe', async () => {
    const subscription = new RpcSubscription('own', async () => true)
    await subscription.unsubscribe()
    await subscription.closed
  })

  it('keeps a connection that was opened after close when the old one ends', async () => {
    MockWebSocket.instances.length = 0
    const { ethereum } = createErpcClient({
      apiKey: 'key',
      webSocket: SlowCloseWebSocket as unknown as typeof WebSocket,
    })
    const first = await ethereum.subscriptions.subscribe('newHeads', () => {})
    ethereum.subscriptions.close()
    await first.closed
    const second = await ethereum.subscriptions.subscribe('newHeads', () => {})
    MockWebSocket.instances[0]?.dispatchEvent(new Event('close'))

    expect(await second.unsubscribe()).toBe(true)
    expect(MockWebSocket.instances).toHaveLength(2)
  })

  it('delivers the notifications that arrive together with the subscribe answer', async () => {
    class EagerWebSocket extends MockWebSocket {
      override send(data: string): void {
        super.send(data)
        queueMicrotask(() => {
          this.notify('first')
          this.notify('second')
        })
      }
    }
    const { ethereum, solana, close } = createErpcClient({
      apiKey: 'key',
      webSocket: EagerWebSocket as unknown as typeof WebSocket,
    })
    const received: unknown[] = []
    const heads = await ethereum.subscriptions.subscribe('newHeads', (head) => received.push([heads.id, head]))
    const slots = await solana.subscriptions.rawSubscribe('slotSubscribe', [], 'slotUnsubscribe', (slot) =>
      received.push([slots.id, slot]))
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    expect(received).toEqual([['sub-1', 'first'], ['sub-1', 'second'], ['sub-1', 'first'], ['sub-1', 'second']])

    await ethereum.subscriptions.subscribe('newHeads', () => received.push('after close'))
    close()
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    expect(received).not.toContain('after close')
  })

  it('opens Base subscriptions on the hosted root and on a direct URL', async () => {
    MockWebSocket.instances.length = 0
    const webSocket = MockWebSocket as unknown as typeof WebSocket
    const hosted = createErpcClient({ apiKey: 'base-key', webSocket })
    const direct = createErpcClient({
      baseRpc: { httpUrl: 'https://node.example/rpc', webSocketUrl: 'wss://node.example/socket' },
      webSocket,
    })
    const httpOnly = createErpcClient({ baseRpc: { httpUrl: 'https://node.example/rpc' }, webSocket })
    const heads: unknown[] = []
    await hosted.base.subscriptions.subscribe('newHeads', (head) => heads.push(head))
    await direct.base.subscriptions.subscribe('newHeads', () => undefined)
    expect(MockWebSocket.instances.map(({ url }) => url)).toEqual([
      'wss://base.erpc.global/?api-key=base-key',
      'wss://node.example/socket',
    ])
    MockWebSocket.instances[0]?.notify({ number: '0x1' })
    await Promise.resolve()
    expect(heads).toEqual([{ number: '0x1' }])
    await expect(httpOnly.base.subscriptions.subscribe('newHeads', () => undefined))
      .rejects.toMatchObject({ code: 'ERPC_NOT_CONFIGURED', namespace: 'base.subscriptions' })
    for (const client of [hosted, direct, httpOnly]) client.close()
    expect(MockWebSocket.instances.map(({ readyState }) => readyState)).toEqual([3, 3])
  })

  it('keeps the path and the headers of a direct Base WebSocket out of the endpoint and errors', async () => {
    class RefusingWebSocket extends MockWebSocket {
      override send(data: string): void {
        const { id } = JSON.parse(data) as { readonly id: number }
        const error = { code: -32000, message: 'no path-secret, no header-secret' }
        queueMicrotask(() => this.dispatchEvent(
          new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', id, error }) }),
        ))
      }
    }
    const { base, close } = createErpcClient({
      baseRpc: {
        headers: { 'x-node-key': 'header-secret' },
        httpUrl: 'https://node.example',
        webSocketUrl: 'wss://node.example/path-secret',
      },
      webSocket: RefusingWebSocket as unknown as typeof WebSocket,
    })
    expect(base.subscriptions.rpc.endpoint).toBe('wss://node.example/')
    await expect(base.subscriptions.subscribe('newHeads', () => undefined))
      .rejects.toMatchObject({ message: 'no [REDACTED], no [REDACTED]' })
    close()
  })

  it('subscribes, dispatches notifications, and unsubscribes', async () => {
    MockWebSocket.instances.length = 0
    const received: unknown[] = []
    const avalancheReceived: unknown[] = []
    const client = createErpcClient({
      apiKey: 'ws-secret',
      fetch: async () => new Response('{}'),
      webSocket: MockWebSocket as unknown as typeof globalThis.WebSocket,
    })

    const subscription = await client.ethereum.subscriptions.subscribe(
      'newHeads',
      (value) => received.push(value),
    )
    const socket = MockWebSocket.instances[0]
    expect(socket).toBeDefined()
    expect(socket?.url).toBe(
      'wss://edge.erpc.global/eth?api-key=ws-secret',
    )

    socket?.notify({ number: '0x2a' })
    await Promise.resolve()
    expect(received).toEqual([{ number: '0x2a' }])
    await expect(subscription.unsubscribe()).resolves.toBe(true)

    const avalancheSubscription =
      await client.avalanche.subscriptions.subscribe('newHeads', (value) =>
        avalancheReceived.push(value),
      )
    const avalancheSocket = MockWebSocket.instances[1]
    expect(avalancheSocket?.url).toBe(
      'wss://ava-rpc.erpc.global/ava-ws?api-key=ws-secret',
    )
    avalancheSocket?.notify({ number: '0x10' })
    await Promise.resolve()
    expect(avalancheReceived).toEqual([{ number: '0x10' }])
    await expect(avalancheSubscription.unsubscribe()).resolves.toBe(true)
    client.close()
  })

  it('does not derive a shared WebSocket when a direct endpoint omits one', async () => {
    MockWebSocket.instances.length = 0
    const client = createErpcClient({
      apiKey: 'shared-secret',
      ethereumRpc: { httpUrl: 'https://customer.example/rpc' },
      fetch: async () => new Response('{}'),
      webSocket: MockWebSocket as unknown as typeof globalThis.WebSocket,
    })

    await expect(
      client.ethereum.subscriptions.subscribe('newHeads', () => undefined),
    ).rejects.toMatchObject({
      code: 'ERPC_NOT_CONFIGURED',
      namespace: 'ethereum.subscriptions',
    })
    expect(MockWebSocket.instances).toHaveLength(0)
    client.close()
  })

  it('uses an explicit direct WebSocket URL without adding the API key', async () => {
    MockWebSocket.instances.length = 0
    const client = createErpcClient({
      apiKey: 'shared-secret',
      ethereumRpc: {
        httpUrl: 'https://customer.example/rpc',
        webSocketUrl: 'wss://customer.example/socket?token=a%2Fb',
      },
      fetch: async () => new Response('{}'),
      webSocket: MockWebSocket as unknown as typeof globalThis.WebSocket,
    })

    const subscription = await client.ethereum.subscriptions.subscribe(
      'newHeads',
      () => undefined,
    )
    expect(MockWebSocket.instances[0]?.url).toBe(
      'wss://customer.example/socket?token=a%2Fb',
    )
    await expect(subscription.unsubscribe()).resolves.toBe(true)
    client.close()
  })
})
