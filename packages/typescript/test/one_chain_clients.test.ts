import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import {
  createErpcAvalancheClient,
  createErpcClient,
  createErpcEthereumClient,
  createErpcSolanaClient,
  createTypedErpcClient,
  ErpcTimeoutError,
  type ErpcClientConfig,
  type TypedErpcClient,
} from '../src'

type Call = { readonly id: unknown }
type Closable = { close(): void }

/** Records what a client sends: every HTTP request, and every WebSocket with its messages. */
const recorder = () => {
  const sent: unknown[] = []
  const answer = ({ id }: Call) => ({ jsonrpc: '2.0', id, result: 'answer' })

  class RecordingWebSocket extends EventTarget {
    readyState = 0

    constructor(url: string | URL) {
      super()
      sent.push({ webSocket: String(url) })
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
      const call = JSON.parse(data) as Call
      sent.push({ message: call })
      queueMicrotask(() => {
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(answer(call)) }))
      })
    }
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body)) as Call | Call[]
    sent.push({ body, headers: [...new Headers(init?.headers)], url: String(input) })
    return Response.json(Array.isArray(body) ? body.map(answer) : answer(body))
  }
  return {
    sent,
    settings: { fetch, webSocket: RecordingWebSocket as unknown as typeof WebSocket },
  }
}

interface Pending {
  send(): Promise<unknown>
}

interface OneChainClient {
  readonly subscriptions: { close(): void }
}

/** Makes the calls one after another, and returns what was sent and how each call ended. */
const run = async <TClient extends OneChainClient>(
  create: (config: ErpcClientConfig) => TClient,
  config: ErpcClientConfig,
  calls: (client: TClient) => readonly (Pending | (() => Promise<unknown>))[],
) => {
  const { sent, settings } = recorder()
  const client = create({ ...config, ...settings })
  const ends: string[] = []
  for (const call of calls(client)) {
    ends.push(await (typeof call === 'function' ? call() : call.send()).then(
      (result) => typeof result === 'string' ? result : 'subscribed',
      String,
    ))
  }
  client.subscriptions.close()
  return { ends, sent }
}

const error = (create: (config: ErpcClientConfig) => unknown, config: ErpcClientConfig) => {
  try {
    create(config)
  } catch (thrown) {
    return String(thrown)
  }
  return 'accepted'
}

const HOSTED: readonly ErpcClientConfig[] = [
  { apiKey: 'key' },
  { apiKey: ' key ', headers: { 'x-app': 'test' } },
]
const NODE = {
  headers: { 'x-node': 'own' },
  httpUrl: 'https://node.example/rpc?region=eu',
  webSocketUrl: 'wss://node.example/socket',
}
const HTTP_ONLY = { httpUrl: 'http://node.example:8545' }

describe('clients for one chain', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('creates a Solana client that sends what the whole client sends', async () => {
    expectTypeOf(createErpcSolanaClient).returns.toEqualTypeOf<TypedErpcClient['solana'] & Closable>()
    const calls = (client: TypedErpcClient['solana']) => [
      client.rpc.getSlot({ commitment: 'confirmed' }),
      client.das.getAsset({ id: 'asset' }),
      () => client.subscriptions.accountSubscribe('address', () => {}),
    ]
    for (const config of [
      ...HOSTED,
      { apiKey: 'key', endpoint: 'https://host.example/base/' },
      { solanaRpc: NODE },
      { apiKey: 'key', solanaRpc: HTTP_ONLY },
    ]) {
      const one = await run(createErpcSolanaClient, config, calls)
      expect(one).toEqual(await run((all) => createTypedErpcClient(all).solana, config, calls))
      expect(one.sent.length).toBeGreaterThanOrEqual(2)
    }
  })

  it('creates an Ethereum client that sends what the whole client sends', async () => {
    expectTypeOf(createErpcEthereumClient).returns.toEqualTypeOf<TypedErpcClient['ethereum'] & Closable>()
    const calls = (client: TypedErpcClient['ethereum']) => [
      client.rpc.eth_getBalance('0xowner', 'latest'),
      () => client.subscriptions.subscribe('newHeads', () => {}),
    ]
    for (const config of [
      ...HOSTED,
      { apiKey: 'key', endpoint: 'https://host.example/base/' },
      { ethereumRpc: NODE },
      { apiKey: 'key', ethereumRpc: HTTP_ONLY },
    ]) {
      const one = await run(createErpcEthereumClient, config, calls)
      expect(one).toEqual(await run((all) => createTypedErpcClient(all).ethereum, config, calls))
      expect(one.sent.length).toBeGreaterThanOrEqual(1)
    }
  })

  it('creates an Avalanche client that sends what the whole client sends', async () => {
    expectTypeOf(createErpcAvalancheClient).returns.toEqualTypeOf<TypedErpcClient['avalanche'] & Closable>()
    const calls = (client: TypedErpcClient['avalanche']) => [
      client.rpc.eth_blockNumber(),
      client.pChain.getHeight(),
      client.xChain.getHeight(),
      client.info.upgrades(),
      client.index.cChainBlocks.getLastAccepted({ encoding: 'hex' }),
      client.index.pChainBlocks.getLastAccepted({ encoding: 'hex' }),
      client.index.xChainBlocks.getLastAccepted({ encoding: 'hex' }),
      client.index.xChainTransactions.getLastAccepted({ encoding: 'hex' }),
      () => client.subscriptions.subscribe('newHeads', () => {}),
    ]
    for (const config of [
      ...HOSTED,
      { apiKey: 'key', avalancheEndpoint: 'https://host.example/base/' },
      { avalancheCRpc: NODE },
      { apiKey: 'key', avalancheCRpc: HTTP_ONLY },
    ]) {
      const one = await run(createErpcAvalancheClient, config, calls)
      expect(one).toEqual(await run((all) => createTypedErpcClient(all).avalanche, config, calls))
      expect(one.sent.length).toBeGreaterThanOrEqual(1)
    }
  })

  it('refuses wrong settings with the words of the whole client', () => {
    const shared = [
      {},
      { apiKey: ' ' },
      { apiKey: 1 },
      { apiKey: 'key', timeoutMs: 0 },
      { apiKey: 'key', fetch: 'none' },
    ]
    for (const [create, direct, hosted] of [
      [createErpcSolanaClient, 'solanaRpc', 'endpoint'],
      [createErpcEthereumClient, 'ethereumRpc', 'endpoint'],
      [createErpcAvalancheClient, 'avalancheCRpc', 'avalancheEndpoint'],
    ] as const) {
      for (const wrong of [
        ...shared,
        { [direct]: 'https://node.example' },
        { [direct]: { httpUrl: 'node.example' } },
        { [direct]: { ...HTTP_ONLY, webSocketUrl: 'https://node.example' } },
        { [direct]: { ...HTTP_ONLY, headers: { 'x-node': 1 } } },
        { apiKey: 'key', [hosted]: 'host.example' },
        { apiKey: 'key', [hosted]: 'ftp://host.example' },
        { apiKey: 'key', [hosted]: 'ftp://host.example', timeoutMs: 0 },
      ]) {
        const config = wrong as unknown as ErpcClientConfig
        const refusal = error(create, config)
        expect(refusal).toMatch(/^ErpcConfigError: /u)
        // For a missing key, the whole client names the setting for Solana.
        expect(refusal.replace(`such as ${direct}`, 'such as solanaRpc'))
          .toBe(error(createTypedErpcClient, config))
      }
    }
  })

  it('uses the default for a setting of null', async () => {
    const { sent, settings } = recorder()
    vi.stubGlobal('WebSocket', settings.webSocket)
    vi.stubGlobal('fetch', async (...request: Parameters<typeof globalThis.fetch>) => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      request[1]?.signal?.throwIfAborted()
      return settings.fetch(...request)
    })
    const none = { fetch: null, headers: null, timeoutMs: null, webSocket: null }
    const config = {
      apiKey: 'key', avalancheEndpoint: null, endpoint: null, ...none,
    } as unknown as ErpcClientConfig

    for (const { rpc, subscriptions } of [
      createErpcClient(config).solana,
      createErpcSolanaClient(config),
    ]) {
      await expect(rpc.getSlot().send()).resolves.toBe('answer')
      await subscriptions.accountSubscribe('address', () => {})
      subscriptions.close()
    }
    for (const { rpc, subscriptions } of [
      createErpcEthereumClient(config),
      createErpcAvalancheClient(config),
    ]) {
      await expect(rpc.eth_chainId().send()).resolves.toBe('answer')
      await subscriptions.subscribe('newHeads', () => {})
      subscriptions.close()
    }
    expect(sent.filter((entry) => 'webSocket' in (entry as object))).toHaveLength(4)
  })

  it('ends a call after timeoutMs', async () => {
    const fetch: typeof globalThis.fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error))
      })
    const config = { apiKey: 'key', fetch, timeoutMs: 20 }
    for (const call of [
      createErpcSolanaClient(config).rpc.getSlot(),
      createErpcEthereumClient(config).rpc.eth_chainId(),
      createErpcAvalancheClient(config).rpc.eth_chainId(),
      createErpcClient(config).near.rpc.status(),
      createErpcClient(config).tron.wallet.getNowBlock(),
    ]) {
      await expect(call.send()).rejects.toBeInstanceOf(ErpcTimeoutError)
    }
  }, 2_000)

  it('ends the connection of a client with close', async () => {
    const config = { apiKey: 'key', ...recorder().settings }
    const solana = createErpcSolanaClient(config)
    const ethereum = createErpcEthereumClient(config)
    const avalanche = createErpcAvalancheClient(config)
    const running = [
      await solana.subscriptions.slotSubscribe(() => {}),
      await ethereum.subscriptions.subscribe('newHeads', () => {}),
      await avalanche.subscriptions.subscribe('newHeads', () => {}),
    ]
    for (const client of [solana, ethereum, avalanche]) client.close()
    await Promise.all(running.map(({ closed }) => closed))
  })

  it('names the subscriptions that have no endpoint', async () => {
    const solana = createErpcSolanaClient({ solanaRpc: HTTP_ONLY })
    const ethereum = createErpcEthereumClient({ ethereumRpc: HTTP_ONLY })
    const avalanche = createErpcAvalancheClient({ avalancheCRpc: HTTP_ONLY })
    await expect(solana.subscriptions.accountSubscribe('address', () => {}))
      .rejects.toMatchObject({ namespace: 'solana.subscriptions' })
    await expect(ethereum.subscriptions.subscribe('newHeads', () => {}))
      .rejects.toMatchObject({ namespace: 'ethereum.subscriptions' })
    await expect(avalanche.subscriptions.subscribe('newHeads', () => {}))
      .rejects.toMatchObject({ namespace: 'avalanche.subscriptions' })
  })
})
