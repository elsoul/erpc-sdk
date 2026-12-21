import { describe, expect, it } from 'vitest'
import { createArcClient } from '../src/rpc/arc'
import type { JsonRpcTransport } from '../src/rpc/client'

describe('Arc reads', () => {
  it('preserves raw balance units and call results', async () => {
    const transport: JsonRpcTransport = {
      endpoint: 'https://arc.example/',
      maxBatchSize: 0,
      request: async <TResult>(method: string) =>
        (method === 'eth_chainId' ? '0x13b2' : '0x1234567890abcdef') as TResult,
      batch: async <TResult extends readonly unknown[]>() => [] as unknown as TResult,
    }
    const rpc = createArcClient(transport).rpc
    await expect(rpc.eth_chainId().send()).resolves.toBe('0x13b2')
    await expect(rpc.eth_getBalance('0xabc').send()).resolves.toBe('0x1234567890abcdef')
    await expect(rpc.eth_call({ to: '0xabc', data: '0x' }).send()).resolves.toBe('0x1234567890abcdef')
  })
})
