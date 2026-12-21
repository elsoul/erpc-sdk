import { describe, expect, it } from 'vitest'
import { createArbitrumClient } from '../src/rpc/arbitrum'
import type { JsonRpcTransport } from '../src/rpc/client'

describe('Arbitrum reads', () => {
  it('sends the wire name and parameters of the three reads', async () => {
    const calls: Array<{ readonly method: string; readonly params?: unknown }> = []
    const transport: JsonRpcTransport = {
      endpoint: 'https://arbitrum.example/',
      maxBatchSize: 0,
      request: async <TResult>(method: string, params?: unknown) => {
        calls.push({ method, params })
        return (method === 'eth_chainId' ? '0xa4b1' : '0x0') as TResult
      },
      batch: async <TResult extends readonly unknown[]>() => [] as unknown as TResult,
    }
    const rpc = createArbitrumClient(transport).rpc


    await expect(rpc.eth_chainId().send()).resolves.toBe('0xa4b1')
    await expect(rpc.eth_getBalance('0xabc', 'latest').send()).resolves.toBe('0x0')
    await expect(rpc.eth_call({ to: '0xabc', data: '0x' }, 'latest').send()).resolves.toBe('0x0')
    expect(calls).toEqual([
      { method: 'eth_chainId', params: [] },
      { method: 'eth_getBalance', params: ['0xabc', 'latest'] },
      { method: 'eth_call', params: [{ to: '0xabc', data: '0x' }, 'latest'] },
    ])
  })

  it('omits optional positional parameters instead of serializing undefined', async () => {
    const calls: Array<{ readonly method: string; readonly params?: unknown }> = []
    const transport: JsonRpcTransport = {
      endpoint: 'https://arbitrum.example/',
      maxBatchSize: 0,
      request: async <TResult>(method: string, params?: unknown) => {
        calls.push({ method, params })
        return '0x0' as TResult
      },
      batch: async <TResult extends readonly unknown[]>() => [] as unknown as TResult,
    }
    const rpc = createArbitrumClient(transport).rpc
    await rpc.eth_getBalance('0xabc').send()
    await rpc.eth_call({ to: '0xabc' }).send()
    expect(calls).toEqual([
      { method: 'eth_getBalance', params: ['0xabc'] },
      { method: 'eth_call', params: [{ to: '0xabc' }] },
    ])
  })
})
