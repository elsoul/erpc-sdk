import { describe, expect, it, vi } from 'vitest'

import {
  __testFindProgramAddress,
  __testIsOnCurveZip215,
} from '../src/bridge_local'
import { bridgeSdk, type MayanSwiftV2Quote } from './bridge_cases'
import {
  readFixture,
  runLocalCase,
  type LocalCase,
  type MayanSwiftV2SourceSwapPlan,
} from './bridge_local_cases'

const { createMayanSwiftV2BridgeClient } = bridgeSdk

describe('standalone Mayan Swift v2 local construction', () => {
  it('replays the local source-swap and unsigned-build fixtures', async () => {
    const fixture = await readFixture()
    expect(fixture.schemaVersion).toBe(1)
    expect(fixture.fixtureKind).toBe('mayan-swift-v2-local-build-fixtures')
    const quoteMap = new Map(fixture.quotes.map((entry) => [entry.quoteId, entry.normalizedQuote]))
    const planMap = new Map<string, MayanSwiftV2SourceSwapPlan>()
    for (const entry of fixture.cases) {
      if (entry.method !== 'prepareSourceSwap' || entry.expected.kind !== 'success') continue
      const value = entry.expected.value
      if (value === undefined) throw new Error(`missing expected plan ${entry.caseId}`)
      planMap.set(entry.caseId, value as MayanSwiftV2SourceSwapPlan)
    }
    for (const entry of fixture.cases) {
      const actual = await runLocalCase(fixture, entry, quoteMap, planMap)
      expect(actual.outcome, entry.caseId).toEqual(entry.expected)
      expect(actual.httpTrace, entry.caseId).toEqual(entry.httpTrace)
      expect(actual.rpcTrace, entry.caseId).toEqual(entry.rpcTrace)
    }
  }, 60_000)

  it('refuses a source swap of another coin, amount, or pool than the quote', async () => {
    const fixture = await readFixture()
    const quotes = new Map(fixture.quotes.map((quote) => [quote.quoteId, quote.normalizedQuote]))
    const entry = fixture.cases.find((one) => one.caseId === 'prepare-eurc-solana-to-ethereum-raydium') as LocalCase
    const prepare = async (path: string, value: unknown) => {
      const mutation = { kind: 'source-swap-response-set', path, value }
      return (await runLocalCase(fixture, { ...entry, mutation }, quotes, new Map())).outcome
    }
    const { minimumIntermediateAmount } = entry.expected.value as { minimumIntermediateAmount: string }
    const swapInfo = 'quoteResponse.raw.routePlan.0.swapInfo'
    expect(await prepare(`${swapInfo}.outAmount`, minimumIntermediateAmount)).toMatchObject({ kind: 'success' })

    const other = '11111111111111111111111111111111'
    for (const [path, value] of [
      ['quoteResponse.inputMint', other],
      ['quoteResponse.outputMint', other],
      ['quoteResponse.raw.inputMint', other],
      ['quoteResponse.raw.outputMint', other],
      [`${swapInfo}.inputMint`, other],
      [`${swapInfo}.outputMint`, other],
      [`${swapInfo}.ammKey`, other],
      [`${swapInfo}.inAmount`, '1'],
      [`${swapInfo}.outAmount`, String(BigInt(minimumIntermediateAmount) - 1n)],
      [`${swapInfo}.outAmount`, '18446744073709551616'],
      ['setupInstructions.0.extra', other],
    ] as const) {
      expect(await prepare(path, value), path).toMatchObject({ code: 'BRIDGE_LOCAL_PLAN_INVALID' })
    }
  })

  it('refuses an address of another form, and a fee that is not a text', async () => {
    const fixture = await readFixture()
    const quotes = new Map(fixture.quotes.map((quote) => [quote.quoteId, quote.normalizedQuote]))
    for (const [caseId, context, mutation] of [
      ['prepare-usdc-solana-to-ethereum', { destinationAddress: `0x${'0'.repeat(40)}` }, null],
      ['prepare-usdc-ethereum-to-solana', { swapperAddress: '1'.repeat(32) }, null],
      ['prepare-usdc-ethereum-to-solana', {}, { kind: 'quote-raw-set', path: 'refundRelayerFee64', value: 0 }],
    ] as const) {
      const entry = fixture.cases.find((one) => one.caseId === caseId) as LocalCase
      const changed = { ...entry, context: { ...entry.context, ...context }, mutation }
      expect((await runLocalCase(fixture, changed, quotes, new Map())).outcome, caseId)
        .toMatchObject({ code: 'BRIDGE_LOCAL_PLAN_INVALID' })
    }
  })

  it('exercises the final-size boundary through empty mocked lookup tables', async () => {
    const fixture = await readFixture()
    const entry = fixture.cases.find((candidate) => candidate.caseId === 'build-solana-final-size-cap')
    expect(entry?.mutation).toEqual({
      kind: 'boundary',
      path: 'solana.finalTransactionBytes',
      value: '1233',
    })
    if (!entry) return
    const quoteMap = new Map(fixture.quotes.map((candidate) => [candidate.quoteId, candidate.normalizedQuote]))
    const planCase = fixture.cases.find((candidate) => candidate.caseId === entry.sourceSwapPlanRef)
    if (!planCase?.expected.value) return
    const planMap = new Map([[planCase.caseId, planCase.expected.value as MayanSwiftV2SourceSwapPlan]])
    const actual = await runLocalCase(fixture, entry, quoteMap, planMap)
    expect(actual.outcome).toEqual(entry.expected)
    expect(actual.rpcTrace).toEqual(entry.rpcTrace)
  }, 60_000)

  it('does not perform local network work during client construction', () => {
    let calls = 0
    const client = createMayanSwiftV2BridgeClient({
      localBuild: {
        sourceSwapEndpoint: 'https://price-api.mayan.finance/v3',
        ethereumRpc: { httpUrl: 'https://ethereum-rpc.publicnode.com/' },
      },
      fetch: async () => {
        calls += 1
        throw new Error('unexpected request')
      },
    })
    client.close()
    expect(calls).toBe(0)
  })

  it('keeps native Edwards and PDA primitives bounded and deterministic', () => {
    const identity = new Uint8Array(32)
    identity[0] = 1
    const signOne = identity.slice()
    signOne[31] = (signOne[31] ?? 0) | 0x80
    const nonCanonicalY = new Uint8Array(32)
    let prime = (1n << 255n) - 19n
    for (let index = 0; index < nonCanonicalY.length; index += 1) {
      nonCanonicalY[index] = Number(prime & 0xffn)
      prime >>= 8n
    }
    const invalidSqrt = new Uint8Array(32)
    invalidSqrt[0] = 2

    expect(__testIsOnCurveZip215(identity)).toBe(true)
    expect(__testIsOnCurveZip215(signOne)).toBe(true)
    expect(__testIsOnCurveZip215(nonCanonicalY)).toBe(true)
    expect(__testIsOnCurveZip215(invalidSqrt)).toBe(false)

    const program = 'mayan34VedncxdK2XobtvWFDXQASUTBXhUVzt2kKgny'
    const result = __testFindProgramAddress([
      new TextEncoder().encode('STATE_SOURCE'),
      new Uint8Array(32),
      new Uint8Array([2, 0]),
    ], program)
    expect(result.bump).toBeGreaterThanOrEqual(0)
    expect(result.bump).toBeLessThanOrEqual(255)
    expect(result.address).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/u)
    expect(() => __testFindProgramAddress(new Array(17).fill(new Uint8Array()), program)).toThrow()
    expect(() => __testFindProgramAddress([new Uint8Array(33)], program)).toThrow()
  })

  it('bounds streamed source bodies through timeout, cancel, size, and depth', async () => {
    const fixture = await readFixture()
    const quote = fixture.quotes.find((entry) => entry.quoteId === '0x7e6a3fd367955cb68aed7f9186424652')?.normalizedQuote
    if (!quote) throw new Error('missing streamed-body quote')
    const context = {
      quote,
      swapperAddress: 'HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b',
      destinationAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      orderNonce: '0x102132435465768798a9bacbdcedfe0f',
    }
    vi.useFakeTimers()
    vi.setSystemTime((Number(quote.deadline) - 1) * 1000)
    try {
      let cancelled = false
      let release: (() => void) | undefined
      const slow = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{'))
          release = () => controller.close()
        },
        cancel() {
          cancelled = true
        },
        pull() {
          return new Promise<void>((resolve) => {
            release = () => {
              release = undefined
              resolve()
            }
          })
        },
      })
      const timeoutClient = createMayanSwiftV2BridgeClient({
        timeoutMs: 2,
        minimumQuoteValiditySeconds: 0,
        fetch: async () => new Response(slow, { status: 200 }),
      })
      const timed = timeoutClient.prepareSourceSwap(context)
      const timedExpectation = expect(timed).rejects.toMatchObject({ code: 'BRIDGE_TIMEOUT' })
      await vi.advanceTimersByTimeAsync(3)
      await timedExpectation
      timeoutClient.close()
      expect(cancelled).toBe(true)
      release?.()

      let abortCancelled = false
      const abortController = new AbortController()
      const abortStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{'))
        },
        cancel() {
          abortCancelled = true
        },
        pull() {
          return new Promise<void>(() => {})
        },
      })
      const abortClient = createMayanSwiftV2BridgeClient({
        timeoutMs: 10_000,
        minimumQuoteValiditySeconds: 0,
        fetch: async () => new Response(abortStream, { status: 200 }),
      })
      const aborted = abortClient.prepareSourceSwap(context, { signal: abortController.signal })
      await Promise.resolve()
      abortController.abort()
      await expect(aborted).rejects.toMatchObject({ code: 'BRIDGE_ABORTED' })
      abortClient.close()
      expect(abortCancelled).toBe(true)

      const oversizedClient = createMayanSwiftV2BridgeClient({
        minimumQuoteValiditySeconds: 0,
        fetch: async () => new Response('x'.repeat(1024 * 1024 + 1), { status: 200 }),
      })
      await expect(oversizedClient.prepareSourceSwap(context)).rejects.toMatchObject({
        code: 'BRIDGE_PROVIDER_INVALID_RESPONSE',
      })
      oversizedClient.close()

      let declaredOversizeCancelled = false
      const declaredOversizeStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{}'))
        },
        cancel() {
          declaredOversizeCancelled = true
        },
        pull() {
          return new Promise<void>(() => {})
        },
      })
      const declaredOversizeClient = createMayanSwiftV2BridgeClient({
        minimumQuoteValiditySeconds: 0,
        fetch: async () => new Response(declaredOversizeStream, {
          status: 200,
          headers: { 'content-length': String(1024 * 1024 + 1) },
        }),
      })
      await expect(declaredOversizeClient.prepareSourceSwap(context)).rejects.toMatchObject({
        code: 'BRIDGE_PROVIDER_INVALID_RESPONSE',
      })
      declaredOversizeClient.close()
      expect(declaredOversizeCancelled).toBe(true)

      let httpErrorCancelled = false
      const httpErrorStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{}'))
        },
        cancel() {
          httpErrorCancelled = true
        },
        pull() {
          return new Promise<void>(() => {})
        },
      })
      const httpErrorClient = createMayanSwiftV2BridgeClient({
        minimumQuoteValiditySeconds: 0,
        fetch: async () => new Response(httpErrorStream, { status: 503 }),
      })
      await expect(httpErrorClient.prepareSourceSwap(context)).rejects.toMatchObject({
        code: 'BRIDGE_PROVIDER_HTTP',
      })
      httpErrorClient.close()
      expect(httpErrorCancelled).toBe(true)

      let nested = '{}'
      for (let index = 0; index < 33; index += 1) nested = `{"nested":${nested}}`
      const deepClient = createMayanSwiftV2BridgeClient({
        minimumQuoteValiditySeconds: 0,
        fetch: async () => new Response(nested, { status: 200 }),
      })
      await expect(deepClient.prepareSourceSwap(context)).rejects.toMatchObject({
        code: 'BRIDGE_PROVIDER_INVALID_RESPONSE',
      })
      deepClient.close()

      const buildCase = fixture.cases.find((entry) => entry.caseId === 'build-usdc-solana-to-ethereum')
      const buildQuote = buildCase === undefined
        ? undefined
        : fixture.quotes.find((entry) => entry.quoteId === buildCase.quoteId)?.normalizedQuote
      const buildPlanCase = buildCase?.sourceSwapPlanRef === null || buildCase?.sourceSwapPlanRef === undefined
        ? undefined
        : fixture.cases.find((entry) => entry.caseId === buildCase.sourceSwapPlanRef)
      if (!buildCase || !buildQuote || !buildPlanCase?.expected.value) throw new Error('missing RPC oversize fixture')
      let rpcDeclaredOversizeCancelled = false
      const rpcDeclaredOversizeStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{}'))
        },
        cancel() {
          rpcDeclaredOversizeCancelled = true
        },
        pull() {
          return new Promise<void>(() => {})
        },
      })
      const rpcOversizeClient = createMayanSwiftV2BridgeClient({
        minimumQuoteValiditySeconds: 0,
        localBuild: { solanaRpc: { httpUrl: 'https://rpc.example.test' } },
        fetch: async () => new Response(rpcDeclaredOversizeStream, {
          status: 200,
          headers: { 'content-length': String(1024 * 1024 + 1) },
        }),
      })
      await expect(rpcOversizeClient.buildLocalUnsigned({
        quote: buildQuote,
        swapperAddress: buildCase.context.swapperAddress,
        destinationAddress: buildCase.context.destinationAddress,
        orderNonce: buildCase.context.orderNonce,
        sourceSwapPlan: buildPlanCase.expected.value as MayanSwiftV2SourceSwapPlan,
      })).rejects.toMatchObject({ code: 'BRIDGE_SOURCE_RPC_INVALID_RESPONSE' })
      rpcOversizeClient.close()
      expect(rpcDeclaredOversizeCancelled).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses hosted quote validation for local preflight with zero I/O', async () => {
    const fixture = await readFixture()
    const base = fixture.quotes.find((entry) => entry.quoteId === '0x7cc392912037d3040fc65db5596858a3')?.normalizedQuote
    if (!base) throw new Error('missing hosted validation quote')
    const context = {
      quote: base,
      swapperAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      destinationAddress: 'HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b',
      orderNonce: '0x00112233445566778899aabbccddeeff',
    }
    vi.useFakeTimers()
    vi.setSystemTime((Number(base.deadline) - 1) * 1000)
    try {
      const variants: MayanSwiftV2Quote[] = []
      const slippageRaw = JSON.parse(base.rawSignedQuoteJson) as Record<string, unknown>
      slippageRaw.slippageBps = 501
      variants.push({
        ...base,
        slippageBps: 501,
        rawSignedQuoteJson: JSON.stringify(slippageRaw),
      })
      variants.push({
        ...base,
        quoteVerification: 'tampered' as never,
      })
      const boolTokenRaw = JSON.parse(base.rawSignedQuoteJson) as Record<string, unknown>
      ;(boolTokenRaw.fromToken as Record<string, unknown>).chainId = false
      variants.push({ ...base, rawSignedQuoteJson: JSON.stringify(boolTokenRaw) })
      const wrongTokenRaw = JSON.parse(base.rawSignedQuoteJson) as Record<string, unknown>
      ;(wrongTokenRaw.toToken as Record<string, unknown>).chainId = 999
      variants.push({ ...base, rawSignedQuoteJson: JSON.stringify(wrongTokenRaw) })

      for (const quote of variants) {
        let calls = 0
        const client = createMayanSwiftV2BridgeClient({
          minimumQuoteValiditySeconds: 0,
          fetch: async () => {
            calls += 1
            return new Response('{}')
          },
        })
        await expect(client.prepareSourceSwap({ ...context, quote })).rejects.toMatchObject({
          code: 'BRIDGE_LOCAL_PLAN_INVALID',
        })
        client.close()
        expect(calls).toBe(0)
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
