import { describe, expect, it } from 'vitest'
import { createSoneiumClient } from '../src/rpc/soneium'
import type { JsonRpcTransport } from '../src/rpc/client'

describe('Soneium reads', () => {
  it('returns a balance as the endpoint sent it', async () => {
    const transport: JsonRpcTransport = {
      endpoint: 'https://soneium.example/',
      maxBatchSize: 0,
      request: async <TResult>() => '0x0' as TResult,
      batch: async <TResult extends readonly unknown[]>() => [] as unknown as TResult,
    }
    const rpc = createSoneiumClient(transport).rpc
    await expect(rpc.eth_getBalance('0xabc').send()).resolves.toBe('0x0')
  })
})
