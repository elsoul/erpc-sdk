import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  createErpcClient,
  ErpcInvalidResponseError,
  type BaseReadRpcClient,
  type ErpcBaseClient,
  type Hex,
} from '../src'
import { DOCUMENTED_RPC_RESULTS, type DocumentedRpcSchema } from '../src/generated/documented_rpc_methods'
import type { EthereumRpcSchema } from '../src/rpc/ethereum'
import vectors from '../../../registry/fixtures/documented-rpc-vectors.json'

type Rpc = Record<string, (...params: unknown[]) => { send(): Promise<unknown> }>
type Call = { readonly id: number; readonly method: string; readonly params?: unknown }

const answer = (respond: (call: Call) => unknown, sent: unknown[] = []) =>
  createErpcClient({
    apiKey: 'documented-key',
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Call | Call[]
      sent.push(body)
      const reply = (call: Call) => ({ jsonrpc: '2.0', id: call.id, result: respond(call) })
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(reply).reverse() : reply(body)))
    },
  })

const rpcOf = (client: object, namespace: string): Rpc =>
  (client as Record<string, { rpc: unknown }>)[namespace.split('.')[0] ?? '']?.rpc as Rpc

const vectorByName = new Map(vectors.methods.map((vector) => [vector.wireOperation, vector]))

describe.each(vectors.clients)('$namespace', ({ namespace, wireOperations, batchLimit }) => {
  it('offers exactly the documented methods and sends each one once', async () => {
    const sent: Call[] = []
    const client = answer(({ method }) => JSON.parse(vectorByName.get(method)?.resultJson ?? 'null'), sent)
    const rpc = rpcOf(client, namespace)
    expect(Object.keys(rpc).sort()).toEqual(['batch', 'endpoint', 'raw', 'request', ...wireOperations].sort())
    for (const method of wireOperations) {
      const vector = vectorByName.get(method)
      if (vector === undefined) throw new Error(`no vector for ${method}`)
      for (const params of [vector.params, vector.params.slice(0, vector.requiredCount)]) {
        sent.length = 0
        await expect(rpc[method]?.(...params).send()).resolves.toEqual(JSON.parse(vector.resultJson))
        expect(sent).toMatchObject([{ method, params }])
        expect(sent).toHaveLength(1)
      }
    }
    client.close()
  })

  it('sends one batch in call order and refuses one above the limit', async () => {
    const sent: unknown[] = []
    const client = answer(({ id }) => `0x${id}`, sent)
    const { batch } = (client as unknown as Record<string, { rpc: typeof client.polygon.rpc }>)[namespace.split('.')[0] ?? '']!.rpc
    const calls = (length: number) => Array.from({ length }, () => ({ method: 'eth_chainId', params: [] }) as const)
    await expect(batch(calls(3)).send()).resolves.toEqual(['0x1', '0x2', '0x3'])
    await expect(batch(calls(batchLimit + 1)).send()).rejects.toBeInstanceOf(ErpcInvalidResponseError)
    expect(sent).toHaveLength(1)
    client.close()
  })
})

describe('documented EVM clients', () => {
  it('sends null for a skipped middle argument so a later one keeps its place', async () => {
    const sent: Call[] = []
    const client = answer(() => '0x', sent)
    const override = { '0xabc': { balance: '0x1' } }
    await client.polygon.rpc.eth_call({ to: '0xabc' }, undefined, override).send()
    expect(sent[0]?.params).toEqual([{ to: '0xabc' }, null, override])
    client.close()
  })

  it('rejects a typed result of the wrong JSON type but returns it from raw', async () => {
    const wrong = { hex: 1, 'nullable-hex': 1, string: 1, boolean: '0x1', 'address-list': '0x1' }
    let result: unknown
    const client = answer(() => result)
    const rpc = client.kaia.rpc as unknown as Rpc
    for (const [method, kind] of Object.entries(DOCUMENTED_RPC_RESULTS)) {
      if (!(kind in wrong) || rpc[method] === undefined) continue
      result = wrong[kind as keyof typeof wrong]
      await expect(rpc[method]().send(), method).rejects.toBeInstanceOf(ErpcInvalidResponseError)
      await expect(client.kaia.rpc.raw(method, []).send(), method).resolves.toEqual(result)
    }
    client.close()
  })

  it('returns the unchecked result of a name an untyped caller passed to request', async () => {
    const sent: Call[] = []
    const client = answer(() => '0x1', sent)
    const { request } = client.polygon.rpc as unknown as { request(method: string): { send(): Promise<unknown> } }
    await expect(request('eth_newMethod').send()).resolves.toBe('0x1')
    expect(sent).toHaveLength(1)
    client.close()
  })

  it('serves an EIP-1193 style provider through raw', async () => {
    const sent: Call[] = []
    const client = answer(() => '0x2019', sent)
    const provider = {
      request: ({ method, params }: { method: string; params?: readonly unknown[] }) =>
        client.kaia.rpc.raw(method, params).send(),
    }
    await expect(provider.request({ method: 'eth_chainId' })).resolves.toBe('0x2019')
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 1, method: 'eth_chainId' }])
    client.close()
  })

  it('keeps the types of the Ethereum methods and of the first three reads', () => {
    expectTypeOf<Pick<DocumentedRpcSchema, keyof EthereumRpcSchema>>().toEqualTypeOf<EthereumRpcSchema>()
    const client = answer(() => '0x')
    const reads: BaseReadRpcClient = client.base.rpc
    const base: ErpcBaseClient = { rpc: client.base.rpc }
    expect(base.rpc).toBe(reads)
    expectTypeOf(reads.eth_chainId().send()).resolves.toEqualTypeOf<Hex>()
    client.close()
  })
})
