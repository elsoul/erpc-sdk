import { describe, expect, it } from 'vitest'
import { createRobinhoodClient } from '../src/rpc/robinhood'
import type { JsonRpcTransport } from '../src/rpc/client'

describe('Robinhood Chain Public Mainnet reads', () => {
  it('sends the wire name and parameters of its reads', async () => {
    const calls: Array<{ method: string; params?: unknown }> = []
    const transport: JsonRpcTransport = {
      endpoint: 'https://robinhood.example/',
      maxBatchSize: 0,
      request: async <TResult>(method: string, params?: unknown) => {
        calls.push({ method, params })
        return (method === 'eth_chainId' ? '0x1237' : '0x0') as TResult
      },
      batch: async <TResult extends readonly unknown[]>() => [] as unknown as TResult,
    }
    const rpc = createRobinhoodClient(transport).rpc
    await rpc.eth_chainId().send()
    await rpc.eth_getBalance('0xabc', 'latest').send()
    expect(calls).toEqual([
      { method: 'eth_chainId', params: [] },
      { method: 'eth_getBalance', params: ['0xabc', 'latest'] },
    ])
  })
})
