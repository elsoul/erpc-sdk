import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createErpcClient, createMayanSwiftV2BridgeClient, ErpcInvalidResponseError } from '../src/index'

const BRIDGE_CASES = new URL('../../../registry/fixtures/mayan-swift-v2-cases.json', import.meta.url)

/** What applies when a program leaves an option out. No type shows these values. */
describe('default values', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('a bridge request times out after 30 seconds', async () => {
    const bridge = createMayanSwiftV2BridgeClient({
      fetch: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    })
    const failed = vi.fn()
    void bridge
      .getStatus({ sourceChainId: 'eip155:1', sourceTransactionHash: `0x${'1'.repeat(64)}` })
      .catch(failed)

    await vi.advanceTimersByTimeAsync(29_999)
    expect(failed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ code: 'BRIDGE_TIMEOUT' }))
  })

  it('a bridge quote must stay valid for 60 seconds', async () => {
    const { cases } = JSON.parse(await readFile(BRIDGE_CASES, 'utf8')) as {
      readonly cases: readonly { caseId: string; request: never; providerBody: string }[]
    }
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

  it('a batch holds 256 calls, over HTTP and over WebSocket', async () => {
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
    const calls = Array.from({ length: 257 }, () => ({ method: 'getSlot', params: [] }) as const)

    for (const rpc of [client.solana.rpc, overWebSocket]) {
      await expect(rpc.batch(calls.slice(1)).send()).resolves.toHaveLength(256)
      await expect(rpc.batch(calls).send()).rejects.toBeInstanceOf(ErpcInvalidResponseError)
    }
    client.close()
  })
})
