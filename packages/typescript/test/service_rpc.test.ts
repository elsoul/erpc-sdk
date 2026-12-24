import { describe, expect, it } from 'vitest'
import {
  createErpcClient,
  ErpcConfigError,
  ErpcHttpError,
  ErpcInvalidResponseError,
  ErpcJsonRpcError,
  ErpcNotConfiguredError,
  type ErpcClient,
  type ErpcClientConfig,
} from '../src'
import vectors from '../../../registry/fixtures/documented-rpc-vectors.json'

type Method = (...args: unknown[]) => { send(): Promise<unknown> }
type Sent = { readonly url: string; readonly body: string; readonly redirect: string | undefined }

/** Answers every request with `respond(call)`, a JSON text, and records what was sent. */
const answer = (
  respond: (call: { id?: number; method?: string }) => string,
  config: ErpcClientConfig = { apiKey: 'service-key' },
  status = 200,
) => {
  const sent: Sent[] = []
  const client = createErpcClient({
    ...config,
    fetch: async (input, init) => {
      const body = String(init?.body)
      sent.push({ url: String(input), body, redirect: init?.redirect })
      const call = JSON.parse(body) as { id: number }[] | { id: number }
      const text = Array.isArray(call)
        ? `[${call.map(respond).reverse().join()}]`
        : respond(call)
      return new Response(text, { status })
    },
  })
  return { client, sent }
}

const envelope = (result: string) => ({ id }: { id?: number }) =>
  id === undefined ? result : `{"jsonrpc":"2.0","id":${id},"result":${result}}`

// The methods of earlier releases, which have tests of their own.
const RELEASED: Record<string, readonly string[]> = {
  'bitcoin-extended': [
    'estimateSmartFee', 'getBestBlockHash', 'getBlock', 'getBlockchainInfo', 'getBlockCount',
    'getBlockHash', 'getBlockHeader', 'getMempoolInfo', 'getNetworkInfo', 'getRawMempool',
    'getRawTransaction', 'getTxOut',
  ],
  'near-extended': ['status', 'block', 'viewAccount'],
}

const surface = (client: ErpcClient, methodSetId: string): Record<string, Method> =>
  ({
    'bitcoin-extended': client.bitcoin.rpc,
    'near-extended': client.near.rpc,
    'tron-wallet': client.tron.wallet,
    'tron-wallet-solidity': client.tron.walletSolidity,
  })[methodSetId] as unknown as Record<string, Method>

// NEAR block heights are bigint in TypeScript.
const nearArgument = (value: unknown): unknown => {
  if (typeof value === 'number') return BigInt(value)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, nearArgument(item)]))
}

const plain = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'bigint' ? `#${item}`
      : typeof item === 'object' && item !== null && 'value' in item ? `#${String(item.value)}`
        : item))

const exact = (json: string): unknown =>
  JSON.parse(json.replace(/([:[,]|^)(-?\d[\d.eE+-]*)(?=[,\]}]|$)/gu, '$1"#$2"'))

describe.each(vectors.services)('$methodSetId', ({ methodSetId, batchLimit, methods }) => {
  const near = methodSetId === 'near-extended'
  it('offers exactly the documented methods', () => {
    const { client } = answer(envelope('{}'))
    const generic = batchLimit === null ? ['endpoint'] : ['batch', 'endpoint', 'raw', 'request']
    expect(Object.keys(surface(client, methodSetId)).sort()).toEqual([
      ...generic,
      ...methods.map(({ publicOperation }) => publicOperation),
      ...RELEASED[methodSetId] ?? [],
    ].sort())
    client.close()
  })

  it.each(methods.map((method) => [method.publicOperation, method] as const))('sends %s once with its documented parameters', async (_name, method) => {
    const { client, sent } = answer(envelope(method.resultJson))
    const call = surface(client, methodSetId)[method.publicOperation]
    const args = near ? method.arguments.map(nearArgument) : method.arguments
    for (const [given, params] of [
      [args, method.params],
      [args.slice(0, method.requiredCount), method.requiredParams],
    ] as const) {
      sent.length = 0
      const result = await call?.(...given).send()
      expect(plain(result)).toEqual(exact(method.resultJson))
      expect(sent).toHaveLength(1)
      const body = JSON.parse(sent[0]?.body ?? '') as { method: string; params: unknown }
      if (batchLimit === null) {
        expect(sent[0]?.url).toBe(`https://tron.erpc.global${method.wireOperation}?api-key=service-key`)
        expect(body).toEqual(params)
      } else {
        expect(body).toMatchObject({ method: method.wireOperation, params })
      }
    }
    client.close()
  })

  it('rejects a typed result of the wrong JSON type', async () => {
    const { client } = answer(envelope('{"unexpected":1}'))
    for (const { publicOperation, arguments: given, result } of methods) {
      if (result === 'json') continue
      const args = near ? given.map(nearArgument) : given
      await expect(surface(client, methodSetId)[publicOperation]?.(...args).send())
        .rejects.toBeInstanceOf(ErpcInvalidResponseError)
    }
    client.close()
  })
})

describe('Bitcoin and NEAR generic calls', () => {
  it.each(['bitcoin', 'near'] as const)('%s sends a batch in call order and refuses 101 calls', async (chain) => {
    const { client, sent } = answer(({ id }) => `{"jsonrpc":"2.0","id":${id},"result":"r${id}"}`)
    const { rpc } = client[chain]
    const calls = (length: number) => Array.from({ length }, () => ({ method: 'status' }))
    await expect(rpc.batch(calls(100)).send()).resolves.toEqual(calls(100).map((_, index) => `r${index + 1}`))
    await expect(rpc.batch(calls(101)).send()).rejects.toBeInstanceOf(ErpcInvalidResponseError)
    expect(sent).toHaveLength(1)
    await expect(rpc.batch([]).send()).resolves.toEqual([])
    client.close()
  })

  it.each(['bitcoin', 'near'] as const)('%s refuses a batch answer that is incomplete or repeats an id', async (chain) => {
    const { client } = answer(() => '{"jsonrpc":"2.0","id":1,"result":"x"}')
    const calls = [{ method: 'a' }, { method: 'b' }]
    await expect(client[chain].rpc.batch(calls).send()).rejects.toBeInstanceOf(ErpcInvalidResponseError)
    client.close()
  })

  it.each(['bitcoin', 'near'] as const)('%s hides the API key in a batch error', async (chain) => {
    const { client } = answer(({ id }) =>
      `{"jsonrpc":"2.0","id":${id},"error":{"code":-32000,"message":"no service-key","data":{"key":"service-key"}}}`)
    const error = await client[chain].rpc.batch([{ method: 'a' }]).send().catch((value: unknown) => value)
    expect(error).toBeInstanceOf(ErpcJsonRpcError)
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain('service-key')
    client.close()
  })
})

describe('caller-owned endpoints', () => {
  const endpoint = {
    // One value starts with another one, and one has an escape that has no meaning.
    httpUrl: 'https://node.example/evm/1/golf-one/golf-one-more/alpha+one%2Ftwo?bravo+nine%2Fthree&key=charlie%2Ffour&tag=fox6&raw=hotel%zz%2Fseven',
    headers: { authorization: 'Token delta-five', 'x-node-key': 'Bearer echo-six' },
  }
  const echoes = [
    'alpha+one%2Ftwo', 'alpha+one/two', 'alpha%2Bone%2ftwo', 'bravo+nine%2Fthree', 'bravo nine/three', 'charlie%2Ffour', 'charlie/four', 'delta-five',
    'echo-six', 'fox6', '%3Dfox6', '%2Ffox6', '\\u0026fox6', '\\nfox6', 'golf-one-more', 'hotel%zz%2Fseven', 'hotel%zz/seven',
  ]
  const revert = `0x08c379a0${'1'.padStart(64, '0')}`
  const failure = (id: unknown) => ({
    jsonrpc: '2.0',
    id,
    error: { code: -32000, message: echoes.join(' '), data: [revert, ...echoes] },
  })

  it.each([false, true])('keep every spelling of their credentials out of errors (whole batch: %s)', async (wholeBatch) => {
    const client = createErpcClient({
      fetch: async (_input, init) => {
        const call = JSON.parse(String(init?.body)) as { id: number }[] | { id: number }
        const body = !Array.isArray(call)
          ? failure(call.id)
          : wholeBatch ? failure(null) : call.map(({ id }) => failure(id))
        return new Response(JSON.stringify(body))
      },
      ethereumRpc: endpoint,
      solanaRpc: endpoint,
      avalancheCRpc: endpoint,
      polygonRpc: endpoint,
      bitcoinRpc: endpoint,
      nearRpc: endpoint,
      tronRpc: endpoint,
    })
    const { avalanche, bitcoin, ethereum, near, polygon, solana, tron } = client
    const namespaces = [avalanche, bitcoin, ethereum, near, polygon, solana, tron]
      .map(({ rpc }) => rpc as unknown as Record<'raw' | 'batch', Method>)
    for (const rpc of namespaces) {
      for (const pending of [rpc.raw('a'), rpc.batch([{ method: 'a' }])]) {
        const error = await pending.send().then(() => undefined, (value: unknown) => value)
        expect(error).toMatchObject({ rpcCode: -32000, data: expect.arrayContaining([revert]) })
        expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/alpha|bravo|charlie|delta|echo|fox6|golf|more|hotel/u)
      }
    }
    client.close()
  })
})

describe('NEAR references', () => {
  const forms = Object.entries(vectors.nearSelectors)
    .flatMap(([type, entries]) => entries.map((entry) => ({ type, ...entry })))
  const callers: Record<string, (client: ErpcClient, argument: never) => { send(): Promise<unknown> }> = {
    'near-access-keys': ({ near }, keys) => near.rpc.experimentalSingleAccessKeyChanges(keys, { finality: 'final' }),
    'near-block': ({ near }, block) => near.rpc.viewCode('alice.near', block),
    'near-block-id': ({ near }, block) => near.rpc.gasPrice(block),
    'near-chunk': ({ near }, chunk) => near.rpc.chunk(chunk),
    'near-epoch': ({ near }, epoch) => near.rpc.validators(epoch),
    'near-transaction': ({ near }, transaction) => near.rpc.tx(transaction),
    'near-wait-until': ({ near }, status) => near.rpc.sendTx('c2lnbmVk', status),
  }

  it.each(forms)('$type accepts $argument', async ({ type, argument, params }) => {
    const { client, sent } = answer(envelope('{}'))
    await callers[type]?.(client, nearArgument(argument) as never).send()
    const body = JSON.parse(sent[0]?.body ?? '') as { params: unknown }
    if (Array.isArray(body.params)) expect(body.params).toEqual(Object.values(params))
    else expect(body.params).toMatchObject(params)
    client.close()
  })

  it('refuses a reference that names no form or two before sending', () => {
    const { client, sent } = answer(envelope('{}'))
    const { rpc } = client.near
    for (const call of [
      () => rpc.chunk({ chunkId: 'a', blockId: 'b', shardId: 0 } as never),
      () => rpc.validators({} as never),
      () => rpc.tx({ hash: 'a' } as never),
      () => rpc.sendTx('c2lnbmVk', 'SOON' as never),
      () => rpc.gasPrice(-1n),
      () => rpc.chunk({ blockId: 'b', shardId: -1 }),
      () => rpc.viewState('alice.near', '', { finality: 'final' }, 2n ** 64n),
    ]) expect(call).toThrow(ErpcConfigError)
    expect(sent).toHaveLength(0)
    client.close()
  })
})

describe('TRON HTTP API', () => {
  it('keeps every digit of an integer in both directions', async () => {
    const { client, sent } = answer(() => '{"balance":9223372036854775807}')
    const result = await client.tron.wallet.triggerConstantContract({ call_value: 9_223_372_036_854_775_807n }).send()
    expect(plain(result)).toEqual({ balance: '#9223372036854775807' })
    expect(sent[0]?.body).toBe('{"call_value":9223372036854775807}')
    client.close()
  })

  it('adds the path to a direct URL and sends that endpoint\'s query and headers only', async () => {
    const { client, sent } = answer(() => '{}', {
      apiKey: 'service-key',
      tronHttp: { httpUrl: 'https://node.example/v1//path-secret?token=a%2Fb' },
    })
    await client.tron.walletSolidity.getNowBlock().send()
    expect(sent).toEqual([{
      url: 'https://node.example/v1//path-secret/walletsolidity/getnowblock?token=a%2Fb',
      body: '{}',
      redirect: 'manual',
    }])
    expect(client.tron.wallet.endpoint).toBe('https://node.example/')
    client.close()
  })

  it('stays unconfigured when only the JSON-RPC URL is direct', async () => {
    const { client, sent } = answer(() => '{}', {
      apiKey: 'service-key',
      tronRpc: { httpUrl: 'https://node.example/jsonrpc' },
    })
    await expect(client.tron.wallet.getNowBlock().send()).rejects.toBeInstanceOf(ErpcNotConfiguredError)
    expect(client.tron.wallet.endpoint).toBe('')
    expect(sent).toHaveLength(0)
    client.close()
  })

  it('reports an HTTP failure once, and returns an answer that carries an error', async () => {
    const failed = answer(() => '{}', undefined, 502)
    await expect(failed.client.tron.wallet.broadcastHex('00').send()).rejects.toEqual(new ErpcHttpError(502))
    expect(failed.sent).toHaveLength(1)
    failed.client.close()
    const { client } = answer(() => '{"Error":"bad address"}')
    await expect(client.tron.wallet.getAccount('41').send()).resolves.toEqual({ Error: 'bad address' })
    client.close()
  })
})
