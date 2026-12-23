import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createErpcAvalancheClient,
  createErpcClient,
  createErpcCloudClient,
  createErpcEthereumClient,
  createErpcSolanaClient,
  createMayanSwiftV2BridgeClient,
  ErpcInvalidResponseError,
  type MayanSwiftV2LocalContext,
  type MayanSwiftV2Quote,
  type MayanSwiftV2QuoteRequest,
} from '../src/index'

const fixture = async <T>(name: string): Promise<T> =>
  JSON.parse(await readFile(new URL(`../../../registry/fixtures/${name}`, import.meta.url), 'utf8')) as T

const { addresses, batchLimit, timeoutSeconds, webSockets } = await fixture<{
  readonly addresses: Readonly<Record<string, string>>
  readonly batchLimit: number
  readonly timeoutSeconds: number
  readonly webSockets: Readonly<Record<string, string>>
}>('default-values.json')

/** The limit that applies when a program sets none, and one that it sets. */
const timeLimits: readonly { name: string; limit: number; setting: { timeoutMs?: number } }[] = [
  { name: 'the documented time', limit: timeoutSeconds * 1000, setting: {} },
  { name: 'the time that a program sets', limit: 7_000, setting: { timeoutMs: 7_000 } },
]

const TRANSACTION = {
  sourceChainId: 'eip155:1',
  sourceTransactionHash: `0x${'1'.repeat(64)}`,
} as const

/** The quote of a fixture case, which Mayan signed, as a request and as what a local build starts from. */
const bridgeInput = async (id: string): Promise<{
  request: MayanSwiftV2QuoteRequest
  context: MayanSwiftV2LocalContext
}> => {
  const { cases, quotes } = await fixture<{
    readonly cases: readonly { caseId: string; context: MayanSwiftV2LocalContext & { quoteRef?: string } }[]
    readonly quotes: readonly { quoteId: string; normalizedQuote: MayanSwiftV2Quote }[]
  }>('mayan-swift-v2-local-build-cases.json')
  const { context: { quoteRef, ...context } } = cases.find(({ caseId }) => caseId === id)!
  const quote = quotes.find(({ quoteId }) => quoteId === quoteRef)!.normalizedQuote
  const {
    amountIn, destinationChainId, destinationTokenDeploymentId, slippageBps, sourceChainId, sourceTokenDeploymentId,
  } = quote
  return {
    request: {
      amountIn, destinationChainId, destinationTokenDeploymentId, slippageBps, sourceChainId, sourceTokenDeploymentId,
    } as MayanSwiftV2QuoteRequest,
    context: { ...context, quote },
  }
}

/** One call to each service of a bridge, 60 seconds before the deadline of a quote. */
const bridgeCalls = async (
  bridge: ReturnType<typeof createMayanSwiftV2BridgeClient>,
): Promise<Record<string, () => Promise<unknown>>> => {
  const swap = await bridgeInput('prepare-eurc-ethereum-to-solana')
  const { context: transfer } = await bridgeInput('prepare-usdc-solana-to-ethereum')
  vi.setSystemTime((Number(transfer.quote.deadline) - 60) * 1000)
  const sourceSwapPlan = await bridge.prepareSourceSwap(transfer) // This sends no request.
  return {
    bridgeQuote: () => bridge.quoteExactInput(swap.request),
    bridgeStatus: () => bridge.getStatus(TRANSACTION),
    bridgeSourceSwap: () => bridge.prepareSourceSwap(swap.context),
    bridgeOwnNode: () => bridge.buildLocalUnsigned({ ...transfer, sourceSwapPlan }),
  }
}

const ownNode = { solanaRpc: { httpUrl: 'https://node.example.test/' } }

/** One call to each chain. */
const chainCalls = (client: ReturnType<typeof createErpcClient>): Record<string, () => Promise<unknown>> => ({
  solana: () => client.solana.rpc.getSlot().send(),
  ethereum: () => client.ethereum.rpc.eth_chainId().send(),
  bitcoin: () => client.bitcoin.rpc.getBlockCount().send(),
  avalanche: () => client.avalanche.rpc.eth_chainId().send(),
  base: () => client.base.rpc.eth_chainId().send(),
  arbitrum: () => client.arbitrum.rpc.eth_chainId().send(),
  polygon: () => client.polygon.rpc.eth_chainId().send(),
  bsc: () => client.bsc.rpc.eth_chainId().send(),
  optimism: () => client.optimism.rpc.eth_chainId().send(),
  kaia: () => client.kaia.rpc.eth_chainId().send(),
  soneium: () => client.soneium.rpc.eth_chainId().send(),
  monad: () => client.monad.rpc.eth_chainId().send(),
  hyperliquid: () => client.hyperliquid.rpc.eth_chainId().send(),
  arc: () => client.arc.rpc.eth_chainId().send(),
  robinhood: () => client.robinhood.rpc.eth_chainId().send(),
  near: () => client.near.rpc.status().send(),
  tron: () => client.tron.rpc.eth_chainId().send(),
  sui: () => client.sui.grpc.getServiceInfo().send(),
})

/** A server that never answers. */
const silent: typeof fetch = async (_input, init) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
  })

/** What applies when a program leaves an option out. No type shows these values. */
describe('default values', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('each service is asked at its documented address', async () => {
    let asked = ''
    const config = {
      apiKey: 'test-secret',
      fetch: async (input: string | URL | Request): Promise<Response> => {
        const { origin, pathname } = new URL(String(input))
        asked = origin + pathname
        throw new Error('recorded')
      },
    }
    const client = createErpcClient(config)
    const cloud = createErpcCloudClient({ accessToken: 'test-secret', fetch: config.fetch })
    const bridge = createMayanSwiftV2BridgeClient({ fetch: config.fetch, localBuild: ownNode })
    const { index } = client.avalanche
    const calls: Record<string, () => Promise<unknown>> = {
      ...chainCalls(client),
      avalancheCChainBlocks: () => index.cChainBlocks.raw('index.getLastAccepted').send(),
      avalanchePChainBlocks: () => index.pChainBlocks.raw('index.getLastAccepted').send(),
      avalancheXChainBlocks: () => index.xChainBlocks.raw('index.getLastAccepted').send(),
      avalancheXChainTransactions: () => index.xChainTransactions.raw('index.getLastAccepted').send(),
      account: () => client.account.getTokenBalance(),
      usage: () => client.usage.getMonthlyApiKeyUsage(),
      cloudUsage: () => cloud.usage.getMonthlyApiKeyUsage(),
      cloudCatalog: () => cloud.catalog.list(),
      cloudCredit: () => cloud.credit.get(),
      cloudResources: () => cloud.resources.list(),
      cloudResource: () => cloud.resources.get('vps1'),
      cloudResourceStatus: () => cloud.resources.getStatus('vps1'),
      ...await bridgeCalls(bridge),
      solanaAlone: () => createErpcSolanaClient(config).rpc.getSlot().send(),
      ethereumAlone: () => createErpcEthereumClient(config).rpc.eth_chainId().send(),
      avalancheAlone: () => createErpcAvalancheClient(config).rpc.eth_chainId().send(),
    }
    const found: Record<string, string> = {}
    for (const [name, call] of Object.entries(calls)) {
      asked = ''
      await expect(call(), name).rejects.toBeDefined()
      found[name] = asked
    }
    expect(found).toEqual({
      ...addresses,
      bridgeOwnNode: ownNode.solanaRpc.httpUrl,
      solanaAlone: addresses.solana,
      ethereumAlone: addresses.ethereum,
      avalancheAlone: addresses.avalanche,
    })
    const { solana, ethereum, avalanche, base } = client
    expect(Object.entries({ solana, ethereum, avalanche, base }).map(
      ([name, chain]) => [name, chain.subscriptions.rpc.endpoint],
    )).toEqual(Object.entries(webSockets))
  })

  it.each(timeLimits)('each request and each subscription times out after $name', async ({ limit, setting }) => {
    class SilentWebSocket extends EventTarget {
      close(): void {}
    }
    class OpenWebSocket extends SilentWebSocket {
      constructor() {
        super()
        queueMicrotask(() => this.dispatchEvent(new Event('open')))
      }
      send(): void {}
    }
    const webSocket = SilentWebSocket as unknown as typeof WebSocket
    const config = { apiKey: 'test-secret', fetch: silent, webSocket, ...setting }
    const client = createErpcClient(config)
    const openClient = createErpcClient({ ...config, webSocket: OpenWebSocket as unknown as typeof WebSocket })
    const cloud = createErpcCloudClient({ accessToken: 'test-secret', fetch: silent, ...setting })
    const node = { httpUrl: 'https://node.example.test' }
    const nodeWithWebSocket = { ...node, webSocketUrl: 'wss://node.example.test' }
    const ownNodes = createErpcClient({
      ...setting,
      fetch: silent,
      webSocket,
      arbitrumRpc: node,
      arcRpc: node,
      avalancheCRpc: nodeWithWebSocket,
      baseRpc: nodeWithWebSocket,
      bitcoinRpc: node,
      bscRpc: node,
      ethereumRpc: nodeWithWebSocket,
      hyperliquidRpc: node,
      kaiaRpc: node,
      monadRpc: node,
      nearRpc: node,
      optimismRpc: node,
      polygonRpc: node,
      robinhoodRpc: node,
      solanaRpc: nodeWithWebSocket,
      soneiumRpc: node,
      suiGrpcWeb: { baseUrl: node.httpUrl },
      tronHttp: node,
      tronRpc: node,
    })
    const subscriptions = [client, ownNodes].flatMap((erpc) => [
      () => erpc.solana.subscriptions.accountSubscribe('address', () => {}),
      ...[erpc.ethereum, erpc.avalanche, erpc.base].map(
        (chain) => () => chain.subscriptions.subscribe('newHeads', () => {}),
      ),
    ])
    const ends = [
      ...Object.values(chainCalls(client)),
      ...Object.values(chainCalls(ownNodes)),
      ...subscriptions,
      () => openClient.ethereum.subscriptions.subscribe('newHeads', () => {}),
      () => client.avalanche.index.xChainBlocks.raw('index.getLastAccepted').send(),
      () => client.tron.wallet.getNowBlock().send(),
      () => ownNodes.tron.wallet.getNowBlock().send(),
      () => client.account.getTokenBalance(),
      () => client.usage.getMonthlyApiKeyUsage(),
      () => cloud.usage.getMonthlyApiKeyUsage(),
      () => createErpcSolanaClient(config).rpc.getSlot().send(),
      () => createErpcEthereumClient(config).rpc.eth_chainId().send(),
      () => createErpcAvalancheClient(config).rpc.eth_chainId().send(),
    ].map((call) => {
      const failed = vi.fn()
      call().catch(failed)
      return failed
    })

    await vi.advanceTimersByTimeAsync(limit - 1)
    for (const failed of ends) expect(failed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    const timeout = expect.objectContaining({ code: 'ERPC_TIMEOUT', timeoutMs: limit })
    for (const failed of ends) expect(failed).toHaveBeenCalledWith(timeout)
  })

  it.each(timeLimits)('each bridge request times out after $name', async ({ limit, setting }) => {
    const bridge = createMayanSwiftV2BridgeClient({ ...setting, fetch: silent, localBuild: ownNode })
    const ends = Object.values(await bridgeCalls(bridge)).map((call) => {
      const failed = vi.fn()
      call().catch(failed)
      return failed
    })

    await vi.advanceTimersByTimeAsync(limit - 1)
    for (const failed of ends) expect(failed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    for (const failed of ends) {
      expect(failed).toHaveBeenCalledWith(expect.objectContaining({ code: 'BRIDGE_TIMEOUT' }))
    }
  })

  it('a bridge quote must stay valid for 60 seconds', async () => {
    const { cases } = await fixture<{
      readonly cases: readonly { caseId: string; request: never; providerBody: string }[]
    }>('mayan-swift-v2-cases.json')
    const { request, providerBody } = cases.find(
      ({ caseId }) => caseId === 'quote-eth-sol-zero-validity-margin',
    )!
    const deadline = Number(/"deadline64":"?(\d+)/.exec(providerBody)![1])
    const bridge = createMayanSwiftV2BridgeClient({ fetch: async () => new Response(providerBody) })

    vi.setSystemTime((deadline - 60) * 1000)
    await expect(bridge.quoteExactInput(request)).resolves.toBeDefined()
    vi.setSystemTime((deadline - 59) * 1000)
    await expect(bridge.quoteExactInput(request)).rejects.toMatchObject({
      code: 'BRIDGE_QUOTE_EXPIRED',
    })
  })

  it('a batch holds the documented number of calls, over HTTP and over WebSocket', async () => {
    const answers = (body: string): string =>
      JSON.stringify(
        (JSON.parse(body) as { id: number }[]).map(({ id }) => ({ jsonrpc: '2.0', id, result: 1 })),
      )
    class AnsweringWebSocket extends EventTarget {
      readyState = 1
      constructor() {
        super()
        queueMicrotask(() => this.dispatchEvent(new Event('open')))
      }
      send(body: string): void {
        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: answers(body) })))
      }
      close(): void {}
    }
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: async (_input, init) => new Response(answers(String(init?.body))),
      webSocket: AnsweringWebSocket as unknown as typeof WebSocket,
    })
    const overWebSocket = client.solana.subscriptions.rpc as unknown as typeof client.solana.rpc
    const calls = Array.from({ length: batchLimit + 1 }, () => ({ method: 'getSlot', params: [] }) as const)

    for (const rpc of [client.solana.rpc, overWebSocket]) {
      await expect(rpc.batch(calls.slice(1)).send()).resolves.toHaveLength(batchLimit)
      await expect(rpc.batch(calls).send()).rejects.toBeInstanceOf(ErpcInvalidResponseError)
    }
    client.close()
  })
})
