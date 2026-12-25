// Runs the shared cases of a bridge that is built locally.
import { readFile } from 'node:fs/promises'
import { expect } from 'vitest'

import { bridgeSdk, captureHeaders, clone, type MayanSwiftV2Quote } from './bridge_cases'

const { BridgeError, createMayanSwiftV2BridgeClient } = bridgeSdk

export type MayanSwiftV2SourceSwapPlan =
  Awaited<ReturnType<InstanceType<typeof bridgeSdk.MayanSwiftV2BridgeClient>['prepareSourceSwap']>>

interface LocalQuoteRecord {
  readonly quoteId: string
  readonly normalizedQuote: MayanSwiftV2Quote
}

interface LocalMock {
  readonly mockId: string
  readonly request: {
    readonly method: string
    readonly url: string
    readonly headers: Record<string, string>
    readonly body: string | null
  }
  readonly response: {
    readonly status: number
    readonly headers: Record<string, string>
    readonly body: string
  }
}

interface LocalExpected {
  readonly kind: 'success' | 'sdk-error'
  readonly value?: unknown
  readonly code?: string
  readonly message?: string
  readonly reason?: string
  readonly status?: number
}

export interface LocalCase {
  readonly caseId: string
  readonly method: 'prepareSourceSwap' | 'buildLocalUnsigned'
  readonly capabilityId: string
  readonly quoteId: string
  readonly context: {
    readonly quoteRef: string
    readonly swapperAddress: string
    readonly destinationAddress: string
    readonly orderNonce: string
  }
  readonly sourceSwapMockIds: readonly string[]
  readonly rpcMockIds: readonly string[]
  readonly sourceSwapPlanRef: string | null
  readonly expected: LocalExpected
  readonly httpTrace: readonly Record<string, unknown>[]
  readonly rpcTrace: readonly Record<string, unknown>[]
  readonly mutation: Record<string, unknown> | null
  readonly config: Record<string, unknown>
}

interface LocalFixture {
  readonly schemaVersion: number
  readonly fixtureKind: string
  readonly capabilityAsOfDate: string
  readonly capabilityDigest: string
  readonly localFixtureDigest: string
  readonly quotes: readonly LocalQuoteRecord[]
  readonly sourceSwapMocks: readonly LocalMock[]
  readonly rpcMocks: readonly LocalMock[]
  readonly cases: readonly LocalCase[]
}

interface LocalRun {
  readonly outcome: Record<string, unknown>
  readonly httpTrace: readonly Record<string, unknown>[]
  readonly rpcTrace: readonly Record<string, unknown>[]
}

const fixtureUrl = new URL(
  '../../../registry/fixtures/mayan-swift-v2-local-build-cases.json',
  import.meta.url,
)

export const readFixture = async (): Promise<LocalFixture> =>
  JSON.parse(await readFile(fixtureUrl, 'utf8')) as LocalFixture

const setPath = (root: unknown, path: string, value: unknown): void => {
  const parts = path.split('.').flatMap((part) => part.replace(/\[(\d+)\]/gu, '.$1').split('.'))
  if (parts.length === 0) throw new Error('empty mutation path')
  let cursor: unknown = root
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index]
    if (part === undefined || cursor === null || typeof cursor !== 'object') throw new Error('invalid mutation path')
    cursor = Array.isArray(cursor)
      ? cursor[Number(part)]
      : (cursor as Record<string, unknown>)[part]
  }
  const leaf = parts[parts.length - 1]
  if (leaf === undefined || cursor === null || typeof cursor !== 'object') throw new Error('invalid mutation path')
  if (Array.isArray(cursor)) cursor[Number(leaf)] = value
  else (cursor as Record<string, unknown>)[leaf] = value
}

const mutateQuote = (
  quote: MayanSwiftV2Quote,
  mutation: Record<string, unknown> | null,
): MayanSwiftV2Quote => {
  if (mutation === null) return clone(quote)
  const kind = mutation.kind
  const path = mutation.path
  if (typeof kind !== 'string' || typeof path !== 'string') throw new Error('invalid quote mutation')
  const result = clone(quote)
  if (kind === 'quote-normalized-set') {
    setPath(result, path, mutation.value)
    return result
  }
  if (kind === 'quote-raw-set') {
    const raw = JSON.parse(result.rawSignedQuoteJson) as unknown
    setPath(raw, path, mutation.value)
    return { ...result, rawSignedQuoteJson: JSON.stringify(raw) }
  }
  return result
}

const mutateSourceMock = (
  mock: LocalMock,
  mutation: Record<string, unknown> | null,
): LocalMock => {
  if (mutation === null || mutation.kind !== 'source-swap-response-set' || typeof mutation.path !== 'string') return clone(mock)
  const body = JSON.parse(mock.response.body) as unknown
  setPath(body, mutation.path, mutation.value)
  return {
    ...clone(mock),
    response: { ...mock.response, body: JSON.stringify(body) },
  }
}

const mutateRpcMock = (
  mock: LocalMock,
  mutation: Record<string, unknown> | null,
  applyEnvelopeMutation = false,
): LocalMock => {
  // A build for EURC reads accounts twice. A mutation is for the first read, of the lookup tables.
  if (mock.request.body?.includes('"dataSlice"')) return clone(mock)
  if (mutation?.kind === 'boundary') {
    const request = requestBodyParts(mock.request.body)
    if (request?.method !== 'getMultipleAccounts') return clone(mock)
    const body = JSON.parse(mock.response.body) as unknown
    const values = (body as Record<string, unknown>)?.result as Record<string, unknown> | undefined
    if (!values || !Array.isArray(values.value)) return clone(mock)
    const emptyData = new Uint8Array(56)
    emptyData[0] = 1
    emptyData[4] = 0xff
    emptyData[5] = 0xff
    emptyData[6] = 0xff
    emptyData[7] = 0xff
    emptyData[8] = 0xff
    emptyData[9] = 0xff
    emptyData[10] = 0xff
    emptyData[11] = 0xff
    for (const value of values.value) {
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const account = value as Record<string, unknown>
        if (Array.isArray(account.data) && typeof account.data[0] === 'string') {
          account.data[0] = Buffer.from(emptyData).toString('base64')
        }
      }
    }
    return {
      ...clone(mock),
      response: { ...mock.response, body: JSON.stringify(body) },
    }
  }
  if (applyEnvelopeMutation && mutation?.kind === 'rpc-envelope-set' && typeof mutation.path === 'string') {
    const body = JSON.parse(mock.response.body) as Record<string, unknown>
    if (mutation.path === 'id' || mutation.path === 'jsonrpc') {
      body[mutation.path] = mutation.value
    } else if (mutation.path === 'version') {
      body.jsonrpc = mutation.value
    } else if (mutation.path === 'depth') {
      const depth = Number(mutation.value)
      let nested: unknown = body.result
      for (let index = 0; index < depth; index += 1) nested = { nested }
      body.result = nested
    } else if (mutation.path === 'size') {
      body.result = 'x'.repeat(Number(mutation.value))
    }
    return {
      ...clone(mock),
      response: { ...mock.response, body: JSON.stringify(body) },
    }
  }
  if (mutation === null || mutation.kind !== 'rpc-response-set' || typeof mutation.path !== 'string') return clone(mock)
  const body = JSON.parse(mock.response.body) as unknown
  const request = requestBodyParts(mock.request.body)
  const method = typeof request?.method === 'string' ? request.method : ''
  const prefix = `${method}.`
  if (!mutation.path.startsWith(prefix)) return clone(mock)
  const responsePath = mutation.path.startsWith(prefix) ? mutation.path.slice(prefix.length) : mutation.path
  setPath(body, responsePath === 'result' ? responsePath : `result.${responsePath}`, mutation.value)
  return {
    ...clone(mock),
    response: { ...mock.response, body: JSON.stringify(body) },
  }
}

const mutatePlan = (
  plan: MayanSwiftV2SourceSwapPlan,
  mutation: Record<string, unknown> | null,
): MayanSwiftV2SourceSwapPlan => {
  if (mutation === null || mutation.kind !== 'plan-set' || typeof mutation.path !== 'string') return clone(plan)
  const result = clone(plan)
  setPath(result, mutation.path, mutation.value)
  return result
}

const mutateConfig = (
  config: Record<string, unknown>,
  mutation: Record<string, unknown> | null,
): Record<string, unknown> => {
  if (mutation === null || mutation.kind !== 'config-set' || typeof mutation.path !== 'string') return clone(config)
  const result = clone(config)
  setPath(result, mutation.path, mutation.value)
  return result
}

const response = (mock: LocalMock): Response => new Response(mock.response.body, {
  status: mock.response.status,
  headers: mock.response.headers,
})

const requestBodyParts = (value: string | null): { method: unknown; params: unknown } | null => {
  if (value === null) return null
  try {
    const parsed = JSON.parse(value) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    return { method: record.method, params: record.params }
  } catch {
    return null
  }
}

export const runLocalCase = async (
  fixture: LocalFixture,
  entry: LocalCase,
  quoteMap: ReadonlyMap<string, MayanSwiftV2Quote>,
  planMap: ReadonlyMap<string, MayanSwiftV2SourceSwapPlan>,
): Promise<LocalRun> => {
  const baseQuote = quoteMap.get(entry.quoteId)
  if (!baseQuote) throw new Error(`missing quote ${entry.quoteId}`)
  const mutation = entry.mutation
  const quote = mutateQuote(baseQuote, mutation?.kind === 'quote-normalized-set' || mutation?.kind === 'quote-raw-set' ? mutation : null)
  const context = {
    quote,
    swapperAddress: entry.context.swapperAddress,
    destinationAddress: entry.context.destinationAddress,
    orderNonce: entry.context.orderNonce,
  }
  const planRef = entry.sourceSwapPlanRef === null ? null : planMap.get(entry.sourceSwapPlanRef)
  if (entry.method === 'buildLocalUnsigned' && !planRef) throw new Error(`missing plan ${entry.sourceSwapPlanRef}`)

  const sourceMocks = new Map(
    fixture.sourceSwapMocks
      .filter((mock) => entry.sourceSwapMockIds.includes(mock.mockId))
      .map((mock) => [mock.mockId, mutateSourceMock(mock, mutation)] as const),
  )
  const rpcMocks = new Map(
    entry.rpcMockIds.map((mockId, index) => {
      const mock = fixture.rpcMocks.find((candidate) => candidate.mockId === mockId)
      if (!mock) throw new Error(`missing RPC mock ${mockId}`)
      return [mockId, mutateRpcMock(mock, mutation, index === 0)] as const
    }),
  )
  const httpTrace: Record<string, unknown>[] = []
  const rpcTrace: Record<string, unknown>[] = []
  const transportEvent = mutation?.kind === 'transport' && typeof mutation.event === 'string'
    ? mutation.event
    : null
  const callerAbort = new AbortController()
  const configured = mutateConfig(entry.config, mutation)

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const method = String(init?.method ?? 'GET').toUpperCase()
    const url = String(input)
    const trace = {
      method,
      url,
      headers: captureHeaders(init?.headers),
      body: init?.body === undefined ? null : String(init.body),
    }
    if (method === 'GET') httpTrace.push(trace)
    else rpcTrace.push(trace)
    if (transportEvent === 'rpc-transport-error') throw new Error('rpc transport')
    if (transportEvent === 'source-swap-timeout' || transportEvent === 'rpc-timeout') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('aborted', 'AbortError')),
          { once: true },
        )
      })
    }
    if (transportEvent === 'source-swap-abort' || transportEvent === 'rpc-abort') {
      callerAbort.abort(new Error('caller cancelled'))
      throw new DOMException('aborted', 'AbortError')
    }
    if (method === 'GET') {
      const mock = [...sourceMocks.values()].find((candidate) => candidate.request.url === url)
      if (!mock) throw new Error(`unexpected source-swap request ${url}`)
      return response(mock)
    }
    const actual = requestBodyParts(trace.body as string | null)
    const mock = [...rpcMocks.values()].find((candidate) => {
      if (candidate.request.url !== url) return false
      const expected = requestBodyParts(candidate.request.body)
      return expected?.method === actual?.method && JSON.stringify(expected?.params) === JSON.stringify(actual?.params)
    })
    if (!mock) throw new Error(`unexpected RPC request ${url}`)
    return response(mock)
  }

  const localConfig = configured
  const client = createMayanSwiftV2BridgeClient({
    ...localConfig,
    fetch,
    minimumQuoteValiditySeconds: 0,
    timeoutMs: transportEvent === 'source-swap-timeout' || transportEvent === 'rpc-timeout' ? 5 : 2000,
  })
  const originalDateNow = Date.now
  Date.now = () => (Number(baseQuote.deadline) - 1) * 1000
  let outcome: Record<string, unknown>
  try {
    let value: unknown
    const options = transportEvent === 'source-swap-abort' || transportEvent === 'rpc-abort'
      ? { signal: callerAbort.signal }
      : undefined
    if (entry.method === 'prepareSourceSwap') {
      value = await client.prepareSourceSwap(context, options)
    } else {
      value = await client.buildLocalUnsigned({
        ...context,
        sourceSwapPlan: mutatePlan(planRef as MayanSwiftV2SourceSwapPlan, mutation),
      }, options)
    }
    outcome = { kind: 'success', value: clone(value) }
  } catch (error) {
    if (error instanceof BridgeError) {
      outcome = {
        kind: 'sdk-error',
        code: error.code,
        message: error.message,
        ...(error.reason === undefined ? {} : { reason: error.reason }),
        ...(error.status === undefined ? {} : { status: error.status }),
      }
    } else {
      outcome = { kind: 'transport-error', sourcePreserved: true }
    }
  } finally {
    Date.now = originalDateNow
    client.close()
  }
  const builderApiKey = typeof configured.builderApiKey === 'string'
    ? configured.builderApiKey
    : undefined
  if (builderApiKey !== undefined) {
    for (const request of httpTrace) {
      expect(request.method, entry.caseId).toBe('GET')
      expect(request.headers, entry.caseId).toEqual({ accept: 'application/json' })
      expect(request.body, entry.caseId).toBeNull()
      expect(String(request.url), entry.caseId).not.toContain(builderApiKey)
      expect(String(request.url), entry.caseId).not.toContain(String(configured.builderEndpoint ?? ''))
    }
    expect(httpTrace.every((request) => !String(request.url).endsWith('/build')), entry.caseId).toBe(true)
    if (entry.method === 'prepareSourceSwap') expect(rpcTrace, entry.caseId).toEqual([])
  }
  return { outcome, httpTrace, rpcTrace }
}

export const replayLocalFixtureForParity = async (): Promise<{
  readonly fixture: LocalFixture
  readonly runs: ReadonlyMap<string, LocalRun>
}> => {
  const fixture = await readFixture()
  const quoteMap = new Map(fixture.quotes.map((entry) => [entry.quoteId, entry.normalizedQuote]))
  const planMap = new Map<string, MayanSwiftV2SourceSwapPlan>()
  for (const entry of fixture.cases) {
    if (entry.method !== 'prepareSourceSwap' || entry.expected.kind !== 'success') continue
    if (entry.expected.value === undefined) throw new Error(`missing expected plan ${entry.caseId}`)
    planMap.set(entry.caseId, entry.expected.value as MayanSwiftV2SourceSwapPlan)
  }
  const runs = new Map<string, LocalRun>()
  for (const entry of fixture.cases) {
    runs.set(entry.caseId, await runLocalCase(fixture, entry, quoteMap, planMap))
  }
  return { fixture, runs }
}
