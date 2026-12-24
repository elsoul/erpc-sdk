import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  BitcoinJsonNumber,
  createErpcClient,
  createTypedErpcClient,
  ErpcAbortedError,
  ErpcConfigError,
  ErpcHttpError,
  ErpcInvalidResponseError,
  ErpcJsonRpcError,
  ErpcTimeoutError,
  ErpcTransportError,
  NearJsonNumber,
  PendingRpcBatchRequest,
  type ErpcClient,
  type ErpcClientConfig,
  type ErpcError,
  type JsonValue,
  type RpcBatchCall,
  type RpcSettledResult,
  type SolanaRpcResults,
} from '../src'
import fixture from '../../../registry/fixtures/batch-settled-cases.json'

type Failure = { kind: string; code?: number; data?: unknown; hidden?: string; message?: string; status?: number }
type Case = {
  caseId: string
  apiKey?: string
  body?: unknown
  failure?: Failure
  response?: { call?: number; id?: number }[]
  settled?: { value?: unknown; error?: Failure }[]
  status?: number
}
type Node = { httpUrl: string; headers?: Record<string, string> }
type Sender = {
  /** The settings for the caller's own node, and for ERPC with an API key. */
  own: (node: Node) => ErpcClientConfig
  hosted: (endpoint: string) => ErpcClientConfig
  rpc: (client: ErpcClient) => unknown
}

const NODE_URL = 'https://node.example.test/rpc'
const cases = fixture.cases as Case[]

/** One client for each way the SDK sends a batch. */
const overHttp: Record<string, Sender> = {
  solana: { own: (solanaRpc) => ({ solanaRpc }), hosted: (endpoint) => ({ endpoint }), rpc: ({ solana }) => solana.rpc },
  polygon: { own: (polygonRpc) => ({ polygonRpc }), hosted: () => ({}), rpc: ({ polygon }) => polygon.rpc },
  tron: { own: (tronRpc) => ({ tronRpc }), hosted: () => ({}), rpc: ({ tron }) => tron.rpc },
  bitcoin: { own: (bitcoinRpc) => ({ bitcoinRpc }), hosted: (endpoint) => ({ endpoint }), rpc: ({ bitcoin }) => bitcoin.rpc },
  near: { own: (nearRpc) => ({ nearRpc }), hosted: () => ({}), rpc: ({ near }) => near.rpc },
}
const senders: Record<string, Sender> = {
  ...overHttp,
  'solana over WebSocket': {
    own: (node) => ({ solanaRpc: { ...node, webSocketUrl: node.httpUrl.replace('http', 'ws') } }),
    hosted: (endpoint) => ({ endpoint }),
    rpc: ({ solana }) => solana.subscriptions.rpc,
  },
}

/** Sends to `answer`, over HTTP or over WebSocket. A rejected answer is a lost connection. */
const connect = (
  name: string,
  config: ErpcClientConfig,
  answer: (request: string) => Response | Promise<Response>,
) => {
  const sent: RpcBatchCall[][] = []
  const reply = async (request: string) => {
    sent.push((JSON.parse(request) as RpcBatchCall[]).map(({ method, params }) => ({ method, params }) as RpcBatchCall))
    return answer(request)
  }
  class Socket extends EventTarget {
    readyState = 1
    constructor() { super(); queueMicrotask(() => this.dispatchEvent(new Event('open'))) }
    close(): void {}
    send(request: string): void {
      reply(request).then((response) => response.text()).then(
        (data) => this.dispatchEvent(new MessageEvent('message', { data })),
        () => this.dispatchEvent(new Event('close')),
      )
    }
  }
  const client = createErpcClient({
    ...config,
    fetch: (_input, init) => Promise.race([
      reply(String(init?.body)),
      new Promise<never>((_resolve, reject) => { init?.signal?.addEventListener('abort', reject) }),
    ]),
    webSocket: Socket as unknown as typeof WebSocket,
  })
  const { batch } = senders[name]!.rpc(client) as {
    batch: (calls: readonly RpcBatchCall[]) => PendingRpcBatchRequest<readonly unknown[]>
  }
  return { batch, sent }
}

/** The response of a case, with the ids of the calls that were sent. */
const responseOf = ({ body, response, status = 200 }: Case) => (request: string) => {
  const sent = JSON.parse(request) as { id: number }[]
  const answers = response?.map(({ call, id, ...answer }) => ({
    jsonrpc: '2.0', id: call === undefined ? id : sent[call]!.id, ...answer,
  }))
  return Response.json(answers ?? body, { status })
}

const connectCase = (name: string, one: Case) => connect(
  name,
  one.apiKey === undefined
    ? senders[name]!.own({ httpUrl: NODE_URL })
    : { ...senders[name]!.hosted(NODE_URL), apiKey: one.apiKey },
  responseOf(one),
)

/** The numbers of Bitcoin and NEAR are objects that keep every digit. */
const plain = (value: unknown): unknown => {
  if (value instanceof BitcoinJsonNumber || value instanceof NearJsonNumber) return Number(value.value)
  if (Array.isArray(value)) return value.map(plain)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]))
}

const failureOf = (sending: Promise<unknown>): Promise<unknown> => sending.then(
  (value) => { throw new Error(`resolved with ${JSON.stringify(value)}`) },
  (error: unknown) => error,
)

const expectFailure = (error: unknown, { kind, hidden, code, ...rest }: Failure): void => {
  const type = { http: ErpcHttpError, 'invalid-response': ErpcInvalidResponseError, 'json-rpc': ErpcJsonRpcError }[kind]
  expect(error).toBeInstanceOf(type)
  const { data, message } = error as ErpcJsonRpcError
  expect({ ...(error as object), message, data: plain(data) })
    .toMatchObject({ ...rest, ...(code === undefined ? {} : { rpcCode: code }) })
  if (hidden === undefined) return
  const text = `${String(error)} ${JSON.stringify(error)}`
  expect(text).toContain('[REDACTED]')
  expect(text).not.toContain(hidden)
}

/** Over a WebSocket there is no status, and an answer belongs to a batch only by the ids of its calls. */
const answersEveryCall = ({ response, settled }: Case): boolean =>
  settled !== undefined && response?.length === fixture.calls.length

describe.each(Object.keys(senders))('a batch of %s', (name) => {
  const known = name in overHttp ? cases : cases.filter(answersEveryCall)

  it.each(known.map((one) => [one.caseId, one] as const))('%s', async (_id, one) => {
    const { batch, sent } = connectCase(name, one)
    const pending = batch(fixture.calls)

    const failure = one.failure ?? one.settled?.find(({ error }) => error)?.error
    if (failure) expectFailure(await failureOf(pending.send()), failure)
    else expect(plain(await pending.send())).toEqual(one.settled?.map(({ value }) => value))

    if (one.failure) {
      expectFailure(await failureOf(pending.sendSettled()), one.failure)
    } else {
      const results = await pending.sendSettled()
      expect(results).toHaveLength(fixture.calls.length)
      one.settled?.forEach(({ error, value }, index) => {
        const result = results[index]!
        expect(result.status).toBe(error ? 'rejected' : 'fulfilled')
        if (result.status === 'rejected') expectFailure(result.reason, error!)
        else expect(plain(result.value)).toEqual(value)
      })
    }

    // Both send the same calls, once.
    expect(sent).toEqual([fixture.calls, fixture.calls])
  })

  it('sends nothing for an empty batch or for more calls than the limit', async () => {
    const { batch, sent } = connectCase(name, cases[0]!)
    await expect(batch([]).sendSettled()).resolves.toEqual([])
    const tooMany = Array.from({ length: 257 }, () => fixture.calls[0]!)
    await expect(batch(tooMany).sendSettled()).rejects.toBeInstanceOf(ErpcInvalidResponseError)
    expect(sent).toEqual([])
  })

  it('fails as a whole when the connection is lost, the time is over, or the caller aborts', async () => {
    const own = senders[name]!.own({ httpUrl: NODE_URL })
    const silence = () => new Promise<never>(() => {})

    const lost = connect(name, own, () => Promise.reject(new TypeError('no connection')))
    await expect(lost.batch(fixture.calls).sendSettled()).rejects.toBeInstanceOf(ErpcTransportError)

    const late = connect(name, { ...own, timeoutMs: 20 }, silence)
    await expect(late.batch(fixture.calls).sendSettled()).rejects.toBeInstanceOf(ErpcTimeoutError)

    const caller = new AbortController()
    const sending = connect(name, own, silence).batch(fixture.calls).sendSettled({ signal: caller.signal })
    caller.abort()
    await expect(sending).rejects.toBeInstanceOf(ErpcAbortedError)
  })

  it('keeps the credentials of the caller\'s own node out of the error of each call', async () => {
    const secrets = ['path-secret', 'k3y', 'header-secret']
    const own = senders[name]!.own({
      httpUrl: 'https://node.example.test/path-secret?token=k3y',
      headers: { authorization: 'Bearer header-secret' },
    })
    const error = { code: -32000, message: `refused ${secrets.join(' ')}`, data: secrets }
    const response = fixture.calls.map((_, call) => ({ call, error }))
    const { batch } = connect(name, own, responseOf({ caseId: 'credentials', response }))

    const hidden = secrets.map(() => '[REDACTED]')
    const reason = expect.objectContaining({ message: `refused ${hidden.join(' ')}`, data: hidden }) as unknown
    await expect(batch(fixture.calls).sendSettled()).resolves
      .toEqual(fixture.calls.map(() => ({ status: 'rejected', reason })))
  })
})

describe('sendSettled', () => {
  it.each(Object.keys(overHttp))('refuses an answer of %s that repeats a call or names an unknown one', async (name) => {
    for (const wrong of [{ call: 0 }, { id: 987_654_321 }]) {
      const response = [{ call: 0, result: 10 }, { ...wrong, result: 11 }, { call: 2, result: 30 }]
      const { batch } = connectCase(name, { caseId: 'wrong id', response })
      await expect(batch(fixture.calls).send()).rejects.toBeInstanceOf(ErpcInvalidResponseError)
      await expect(batch(fixture.calls).sendSettled()).rejects.toBeInstanceOf(ErpcInvalidResponseError)
    }
  })

  it('refuses the plain values of a transport that does not know `settled`', async () => {
    const settle = (...results: unknown[]) => new PendingRpcBatchRequest(async () => results).sendSettled()
    const known = [{ status: 'fulfilled', value: 1 }, { status: 'rejected', reason: new ErpcTimeoutError(1) }]
    expect(await settle(...known)).toEqual(known)
    // An EVM receipt has a `status` of its own.
    for (const plain of [1, null, undefined, { status: '0x1' }]) {
      await expect(settle(known[0], plain)).rejects.toThrow(ErpcConfigError)
    }
  })

  it('types each value as `send` does, and each reason as an ErpcError', () => {
    const batch = createTypedErpcClient({ apiKey: 'key' }).solana.rpc.batch([
      { method: 'getSlot', params: [] },
      { method: 'getSupply', params: [] },
    ])
    type Supply = SolanaRpcResults['getSupply']
    expectTypeOf(batch.send).returns.resolves.toEqualTypeOf<readonly [number, Supply]>()
    expectTypeOf(batch.sendSettled).returns.resolves
      .toEqualTypeOf<readonly [RpcSettledResult<number>, RpcSettledResult<Supply>]>()
    expectTypeOf<RpcSettledResult<Supply>>().toEqualTypeOf<
      | { readonly status: 'fulfilled'; readonly value: Supply }
      | { readonly status: 'rejected'; readonly reason: ErpcError }
    >()
    expectTypeOf<RpcSettledResult<Supply>>().toExtend<PromiseSettledResult<Supply>>()
  })

  it('leaves a batch as easy to pass on as it was with `send` alone', () => {
    const { rpc } = createErpcClient({ apiKey: 'key' }).solana
    const typed = rpc.batch([{ method: 'getSlot', params: [] }])
    expectTypeOf(typed).toExtend<PendingRpcBatchRequest<readonly JsonValue[]>>()
    const widen = <T extends readonly JsonValue[]>(
      batch: PendingRpcBatchRequest<T>,
    ): PendingRpcBatchRequest<readonly unknown[]> => batch
    expectTypeOf(widen(typed).sendSettled).returns.resolves
      .toEqualTypeOf<readonly RpcSettledResult<unknown>[]>()
  })
})
