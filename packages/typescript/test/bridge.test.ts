import { writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

import {
  bridgeSdk,
  FROZEN_LEGACY_FIXTURE_CASE_IDS,
  HOSTED_FIXTURE_DIGEST,
  loadBaseQuotes,
  readFixture,
  replay,
  runFixtureCase,
  type BridgeFixtureCase,
} from './bridge_cases'
import { replayLocalFixtureForParity } from './bridge_local_cases'

const {
  BRIDGE_CAPABILITIES_AS_OF_DATE,
  BRIDGE_CAPABILITIES_CONTENT_DIGEST,
  createMayanSwiftV2BridgeClient,
} = bridgeSdk

describe('standalone Mayan Swift v2 bridge', () => {
  it('replays the literal quote, build, status, and safety fixtures', async () => {
    const fixture = await readFixture()
    expect(fixture.schemaVersion).toBe(1)
    expect(fixture.fixtureKind).toBe('mayan-swift-v2-fixtures')
    expect(fixture.capabilityAsOfDate).toBe(BRIDGE_CAPABILITIES_AS_OF_DATE)
    expect(fixture.capabilityDigest).toBe(BRIDGE_CAPABILITIES_CONTENT_DIGEST)
    vi.useFakeTimers()
    try {
      const runs = await replay(fixture)
      for (const entry of fixture.cases) {
        const actual = runs.get(entry.caseId)
        expect(actual?.outcome, entry.caseId).toEqual(entry.expected)
        expect(actual?.trace, entry.caseId).toEqual(entry.httpTrace)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves the frozen original fixture case bodies and order', async () => {
    const fixture = await readFixture()
    const selected = FROZEN_LEGACY_FIXTURE_CASE_IDS.map((caseId) => {
      const entry = fixture.cases.find((candidate) => candidate.caseId === caseId)
      expect(entry, caseId).toBeDefined()
      return entry as BridgeFixtureCase
    })
    expect(selected.map((entry) => entry.caseId)).toEqual([...FROZEN_LEGACY_FIXTURE_CASE_IDS])
    expect(
      createHash('sha256').update(JSON.stringify(selected)).digest('hex'),
    ).toBe('dce10a654672921bc4b26d4d14312abe81c0b93ac1de3fce48be3bd5beb7e5ee')
  })

  it('constructs without I/O and keeps the bridge transport separate from ERPC', () => {
    let calls = 0
    const client = createMayanSwiftV2BridgeClient({
      fetch: async () => {
        calls += 1
        throw new Error('unexpected provider request')
      },
    })
    client.close()
    client.close()
    expect(calls).toBe(0)
  })

  it('refuses an amount of zero, and a Solana transaction hash of another length, before any request', async () => {
    let calls = 0
    const client = createMayanSwiftV2BridgeClient({
      fetch: async () => {
        calls += 1
        throw new Error('no answer')
      },
    })
    const { request } = (await readFixture()).cases.find((entry) => entry.method === 'quote') as BridgeFixtureCase
    const quote = (amountIn: string) => client.quoteExactInput({ ...request, amountIn } as never)
    const status = (bytes: number) => client.getStatus({
      sourceChainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      sourceTransactionHash: '1'.repeat(bytes),
    })
    const refused = { code: 'BRIDGE_INVALID_ARGUMENT' }
    await expect(quote('0')).rejects.toMatchObject(refused)
    for (const bytes of [32, 63, 65]) await expect(status(bytes), String(bytes)).rejects.toMatchObject(refused)
    expect(calls).toBe(0)

    const sent = { code: 'BRIDGE_PROVIDER_TRANSPORT' }
    await expect(quote('1')).rejects.toMatchObject(sent)
    await expect(status(64)).rejects.toMatchObject(sent)
    expect(calls).toBe(2)
  })

  it('refuses the zero address, a padded amount, and a builder without HTTPS', async () => {
    const zero = `0x${'0'.repeat(40)}`
    const fixture = await readFixture()
    vi.useFakeTimers()
    try {
      const quotes = await loadBaseQuotes(fixture)
      const run = async (caseId: string, change: (entry: BridgeFixtureCase) => Partial<BridgeFixtureCase>) => {
        const entry = fixture.cases.find((one) => one.caseId === caseId) as BridgeFixtureCase
        return (await runFixtureCase({ ...entry, ...change(entry) }, quotes)).outcome
      }
      for (const caseId of ['build-eth-sol-synthetic', 'build-usdc-sol-eth-synthetic']) {
        expect(await run(caseId, ({ request }) => ({ request: { ...request, swapperAddress: zero } })), caseId)
          .toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
      }
      for (const wrong of [{ evmSwapRouterAddress: zero }, { expectedAmountOutBaseUnits: '99557029 ' }]) {
        expect(await run('quote-eth-sol-synthetic', ({ providerBody }) => {
          const answer = JSON.parse(String(providerBody)) as { quotes: object[] }
          answer.quotes[0] = { ...answer.quotes[0], ...wrong }
          return { providerBody: JSON.stringify(answer) }
        }), Object.keys(wrong)[0]).toMatchObject({ code: 'BRIDGE_PROVIDER_INVALID_RESPONSE' })
      }
    } finally {
      vi.useRealTimers()
    }
    expect(() => createMayanSwiftV2BridgeClient({ builderEndpoint: 'http://builder.example' }))
      .toThrow(expect.objectContaining({ code: 'BRIDGE_INVALID_ARGUMENT' }))
  })

  it('treats a redirect that the runtime hides like any other redirect', async () => {
    const opaque = { type: 'opaqueredirect', status: 0, ok: false, body: null, text: async () => '' }
    const client = createMayanSwiftV2BridgeClient({ fetch: async () => opaque as unknown as Response })
    await expect(client.getStatus({ sourceChainId: 'eip155:1', sourceTransactionHash: `0x${'1'.repeat(64)}` }))
      .rejects.toMatchObject({ code: 'BRIDGE_PROVIDER_TRANSPORT' })
  })

  it('stops reading an oversized provider stream at the byte cap', async () => {
    vi.useRealTimers()
    const encoder = new TextEncoder()
    let pulls = 0
    let cancelled = false
    let resolveCancelled: (() => void) | undefined
    const cancelledPromise = new Promise<void>((resolve) => {
      resolveCancelled = resolve
    })
    const chunk = encoder.encode('x'.repeat(512 * 1024))
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1
        controller.enqueue(chunk)
      },
      cancel() {
        cancelled = true
        resolveCancelled?.()
      },
    })
    const client = createMayanSwiftV2BridgeClient({
      timeoutMs: 500,
      fetch: async () => new Response(stream),
    })
    try {
      const fixture = await readFixture()
      const quoteCase = fixture.cases.find(
        (entry) => entry.caseId === 'quote-eth-sol-synthetic',
      )
      expect(quoteCase).toBeDefined()
      if (!quoteCase) return
      await expect(client.quoteExactInput(quoteCase.request as never)).rejects.toMatchObject({
        code: 'BRIDGE_PROVIDER_INVALID_RESPONSE',
      })
      await Promise.race([
        cancelledPromise,
        new Promise<void>((resolve) => setTimeout(resolve, 250)),
      ])
      expect(cancelled).toBe(true)
      expect(pulls).toBeLessThanOrEqual(4)
    } finally {
      client.close()
    }
  })

  it('keeps the total timeout active while a provider body is stalled', async () => {
    vi.useRealTimers()
    let pulls = 0
    let cancelled = false
    let resolveStarted: (() => void) | undefined
    let resolveCancelled: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve
    })
    const cancelledPromise = new Promise<void>((resolve) => {
      resolveCancelled = resolve
    })
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        pulls += 1
        resolveStarted?.()
        return new Promise<void>(() => {})
      },
      cancel() {
        cancelled = true
        resolveCancelled?.()
      },
    })
    const client = createMayanSwiftV2BridgeClient({
      timeoutMs: 20,
      fetch: async () => new Response(stream),
    })
    try {
      const fixture = await readFixture()
      const quoteCase = fixture.cases.find(
        (entry) => entry.caseId === 'quote-eth-sol-synthetic',
      )
      expect(quoteCase).toBeDefined()
      if (!quoteCase) return
      const pending = client.quoteExactInput(quoteCase.request as never)
      await started
      await expect(pending).rejects.toMatchObject({ code: 'BRIDGE_TIMEOUT' })
      await Promise.race([
        cancelledPromise,
        new Promise<void>((resolve) => setTimeout(resolve, 250)),
      ])
      expect(pulls).toBeGreaterThan(0)
      expect(cancelled).toBe(true)
    } finally {
      client.close()
    }
  })

  it('cancels a stalled provider body when the caller aborts', async () => {
    vi.useRealTimers()
    let cancelled = false
    let resolveStarted: (() => void) | undefined
    let resolveCancelled: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve
    })
    const cancelledPromise = new Promise<void>((resolve) => {
      resolveCancelled = resolve
    })
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        resolveStarted?.()
        return new Promise<void>(() => {})
      },
      cancel() {
        cancelled = true
        resolveCancelled?.()
      },
    })
    const caller = new AbortController()
    let providerSignal: AbortSignal | undefined
    const client = createMayanSwiftV2BridgeClient({
      timeoutMs: 500,
      fetch: async (_input, init) => {
        providerSignal = init?.signal ?? undefined
        return new Response(stream)
      },
    })
    try {
      const fixture = await readFixture()
      const quoteCase = fixture.cases.find(
        (entry) => entry.caseId === 'quote-eth-sol-synthetic',
      )
      expect(quoteCase).toBeDefined()
      if (!quoteCase) return
      const pending = client.quoteExactInput(quoteCase.request as never, {
        signal: caller.signal,
      })
      await started
      caller.abort(new Error('caller cancelled'))
      await expect(pending).rejects.toMatchObject({ code: 'BRIDGE_ABORTED' })
      await Promise.race([
        cancelledPromise,
        new Promise<void>((resolve) => setTimeout(resolve, 250)),
      ])
      expect(cancelled).toBe(true)
      expect(providerSignal?.aborted).toBe(true)
    } finally {
      client.close()
    }
  })

  it('clears the body deadline and caller listener after a response completes', async () => {
    vi.useRealTimers()
    const caller = new AbortController()
    let providerSignal: AbortSignal | undefined
    const client = createMayanSwiftV2BridgeClient({
      timeoutMs: 20,
      fetch: async (_input, init) => {
        providerSignal = init?.signal ?? undefined
        return new Response('{}')
      },
    })
    try {
      const fixture = await readFixture()
      const quoteCase = fixture.cases.find(
        (entry) => entry.caseId === 'quote-eth-sol-synthetic',
      )
      expect(quoteCase).toBeDefined()
      if (!quoteCase) return
      await expect(
        client.quoteExactInput(quoteCase.request as never, {
          signal: caller.signal,
        }),
      ).rejects.toMatchObject({ code: 'BRIDGE_PROVIDER_INVALID_RESPONSE' })
      caller.abort(new Error('late caller cancellation'))
      await new Promise<void>((resolve) => setTimeout(resolve, 40))
      expect(providerSignal?.aborted).toBe(false)
    } finally {
      client.close()
    }
  })

  it('writes an actual native parity capture only when requested', async () => {
    const outputPath = process.env.ERPC_SDK_BRIDGE_PARITY_OUTPUT
    if (!outputPath) return
    const fixture = await readFixture()
    vi.useFakeTimers()
    try {
      const runs = await replay(fixture)
      const behavior = { quote: [], build: [], status: [] } as {
        quote: Record<string, unknown>[]
        build: Record<string, unknown>[]
        status: Record<string, unknown>[]
      }
      for (const entry of fixture.cases) {
        const run = runs.get(entry.caseId)
        if (!run) throw new Error(`missing fixture run ${entry.caseId}`)
        expect(run.outcome, entry.caseId).toEqual(entry.expected)
        expect(run.trace, entry.caseId).toEqual(entry.httpTrace)
        behavior[entry.method].push({
          caseId: entry.caseId,
          outcome: run.outcome,
          httpTrace: run.trace,
        })
      }
      for (const rows of Object.values(behavior)) {
        rows.sort((left, right) =>
          String(left.caseId).localeCompare(String(right.caseId)),
        )
      }
      // Local transport timeout cases use real abort deadlines; the legacy
      // replay above intentionally runs under fake timers.
      vi.useRealTimers()
      const localCapture = await replayLocalFixtureForParity()
      const localBehavior = {
        prepareSourceSwap: [],
        buildLocalUnsigned: [],
      } as {
        prepareSourceSwap: Record<string, unknown>[]
        buildLocalUnsigned: Record<string, unknown>[]
      }
      for (const entry of localCapture.fixture.cases) {
        const run = localCapture.runs.get(entry.caseId)
        if (!run) throw new Error(`missing local fixture run ${entry.caseId}`)
        expect(run.outcome, entry.caseId).toEqual(entry.expected)
        expect(run.httpTrace, entry.caseId).toEqual(entry.httpTrace)
        expect(run.rpcTrace, entry.caseId).toEqual(entry.rpcTrace)
        localBehavior[entry.method].push({
          caseId: entry.caseId,
          outcome: run.outcome,
          httpTrace: run.httpTrace,
          rpcTrace: run.rpcTrace,
        })
      }
      for (const rows of Object.values(localBehavior)) {
        rows.sort((left, right) =>
          String(left.caseId).localeCompare(String(right.caseId)),
        )
      }
      const runtime =
        process.env.ERPC_SDK_BRIDGE_PARITY_PACKAGE === 'dist'
          ? `typescript-built-dist-${process.version}`
          : `typescript-source-${process.version}`
      await writeFile(
        outputPath,
        `${JSON.stringify({
          snapshotVersion: 2,
          snapshotKind: 'bridge-native-runtime',
          language: 'typescript',
          runtime,
          capabilityAsOfDate: BRIDGE_CAPABILITIES_AS_OF_DATE,
          capabilityDigest: BRIDGE_CAPABILITIES_CONTENT_DIGEST,
          hostedFixtureDigest: HOSTED_FIXTURE_DIGEST,
          localFixtureDigest: localCapture.fixture.localFixtureDigest,
          behavior: { ...behavior, ...localBehavior },
        }, null, 2)}\n`,
        'utf8',
      )
    } finally {
      vi.useRealTimers()
    }
  })
})
