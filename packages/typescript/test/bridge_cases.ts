// Runs the shared cases of the bridge, against the source or against the build.
import { readFile } from 'node:fs/promises'
import { vi } from 'vitest'

type BridgeSdk = typeof import('../src')

export const bridgeSdk: BridgeSdk = process.env.ERPC_SDK_BRIDGE_PARITY_PACKAGE === 'dist'
  ? await import(new URL('../dist/index.js', import.meta.url).href) as BridgeSdk
  : await import('../src')

const { BridgeError, createMayanSwiftV2BridgeClient } = bridgeSdk

export type MayanSwiftV2Quote = Awaited<
  ReturnType<InstanceType<typeof bridgeSdk.MayanSwiftV2BridgeClient>['quoteExactInput']>
>[number]

type QuoteMutation =
  | {
      readonly kind: 'normalized-set'
      readonly path: 'sourceSwap.required'
      readonly value: true
    }
  | {
      readonly kind: 'normalized-set'
      readonly path: 'sourceTokenDeploymentId'
      readonly value: 'deployment-0008' | 'deployment-0011'
    }
  | {
      readonly kind: 'raw-replace'
      readonly path: 'rawSignedQuoteJson'
      readonly from: string
      readonly to: string
    }

export interface BridgeFixtureCase {
  readonly caseId: string
  readonly method: 'quote' | 'build' | 'status'
  readonly request: Record<string, unknown>
  readonly nowSeconds: number
  readonly providerStatus: number | null
  readonly providerBody: string | null
  readonly expected: Record<string, unknown>
  readonly httpTrace: readonly Record<string, unknown>[]
  readonly config: Record<string, unknown> | null
  readonly quoteCaseId: string | null
  readonly quoteMutation?: QuoteMutation
}

interface BridgeFixture {
  readonly schemaVersion: number
  readonly fixtureKind: string
  readonly capabilityAsOfDate: string
  readonly capabilityDigest: string
  readonly cases: readonly BridgeFixtureCase[]
}

interface FixtureRun {
  readonly outcome: Record<string, unknown>
  readonly trace: readonly Record<string, unknown>[]
}

const fixtureUrl = new URL(
  '../../../registry/fixtures/mayan-swift-v2-cases.json',
  import.meta.url,
)

export const FROZEN_LEGACY_FIXTURE_CASE_IDS = [
  'quote-eth-sol-synthetic',
  'quote-sol-eth-synthetic',
  'build-eth-sol-synthetic',
  'build-sol-eth-synthetic',
  'status-eth-inprogress-synthetic',
  'status-eth-completed-synthetic',
  'status-sol-refunded-synthetic',
  'status-sol-unknown-synthetic',
  'status-eth-not-found-synthetic',
  'quote-duplicate-key',
  'quote-malformed-json',
  'quote-expired',
  'quote-mismatched-amount',
  'quote-bad-signature-shape',
  'quote-json-depth-limit',
  'quote-body-size-limit',
  'quote-unsupported-route',
  'build-auth-required-local',
  'build-quote-mismatch',
  'build-evm-forwarder-violation',
  'build-evm-selector-violation',
  'build-evm-value-violation',
  'build-solana-framing-violation',
  'build-solana-fee-payer-violation',
  'build-solana-extra-signer-violation',
  'build-solana-swap-message-violation',
  'build-http-auth-401',
  'build-http-rate-limit-429',
  'quote-redirect-rejected',
  'quote-timeout',
  'quote-aborted',
  'status-invalid-evm-hash',
  'status-invalid-provider-fields',
  'build-eth-sol-wrong-evm-destination',
  'build-sol-eth-wrong-solana-destination',
  'quote-eth-sol-zero-validity-margin',
] as const

export const HOSTED_FIXTURE_DIGEST = '3c414e362b518a3845e365c3c7c6f78e43984aae396be19817ddb53bb0da6283'

export const readFixture = async (): Promise<BridgeFixture> =>
  JSON.parse(await readFile(fixtureUrl, 'utf8')) as BridgeFixture

export const clone = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value)) as T

const applyQuoteMutation = (
  quote: MayanSwiftV2Quote,
  mutation: QuoteMutation | undefined,
): MayanSwiftV2Quote => {
  if (mutation === undefined) return quote
  if (mutation.kind === 'normalized-set') {
    if (mutation.path === 'sourceSwap.required' && mutation.value === true) {
      return {
        ...quote,
        sourceSwap: {
          ...quote.sourceSwap,
          required: mutation.value,
        },
      }
    }
    if (
      mutation.path === 'sourceTokenDeploymentId' &&
      (mutation.value === 'deployment-0008' || mutation.value === 'deployment-0011')
    ) {
      return {
        ...quote,
        sourceTokenDeploymentId: mutation.value,
      }
    }
    throw new Error('unsupported normalized quote mutation')
  }
  if (mutation.kind === 'raw-replace' && mutation.path === 'rawSignedQuoteJson') {
    if (!quote.rawSignedQuoteJson.includes(mutation.from)) {
      throw new Error('raw quote mutation source was not found')
    }
    return {
      ...quote,
      rawSignedQuoteJson: quote.rawSignedQuoteJson.replace(mutation.from, mutation.to),
    }
  }
  throw new Error('unsupported quote mutation')
}

const response = (
  body: string,
  status: number,
): Response => new Response(body, {
  status,
  headers: { 'content-type': 'application/json' },
})

export const captureHeaders = (value: HeadersInit | undefined): Record<string, string> => {
  const headers = new Headers(value)
  return Object.fromEntries(
    [...headers.entries()].map(([name, header]) => [name.toLowerCase(), header]),
  )
}

export const loadBaseQuotes = async (
  fixture: BridgeFixture,
): Promise<ReadonlyMap<string, MayanSwiftV2Quote>> => {
  const quotes = new Map<string, MayanSwiftV2Quote>()
  for (const entry of fixture.cases) {
    if (entry.method !== 'quote' || entry.expected.kind !== 'success') continue
    const body = entry.providerBody
    if (body === null || body === '__SYNTHETIC_BODY_EXCEEDS_1MIB__') continue
    vi.setSystemTime(entry.nowSeconds * 1000)
    const client = createMayanSwiftV2BridgeClient({
      ...(entry.config ?? {}),
      fetch: async () => response(body, entry.providerStatus ?? 200),
    })
    try {
      const value = await client.quoteExactInput(entry.request as never)
      if (value.length > 0) quotes.set(entry.caseId, value[0] as MayanSwiftV2Quote)
    } finally {
      client.close()
    }
  }
  return quotes
}

export const runFixtureCase = async (
  entry: BridgeFixtureCase,
  quotes: ReadonlyMap<string, MayanSwiftV2Quote>,
): Promise<FixtureRun> => {
  vi.setSystemTime(entry.nowSeconds * 1000)
  const trace: Record<string, unknown>[] = []
  const timeout = entry.caseId === 'quote-timeout'
  const body = entry.providerBody
  let abortController: AbortController | undefined
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (body === '__SYNTHETIC_BODY_EXCEEDS_1MIB__') {
      trace.push({
        method: init?.method ?? 'GET',
        url: String(input),
        headers: captureHeaders(init?.headers),
        body: init?.body === undefined ? null : String(init.body),
      })
      return response('x'.repeat(1024 * 1024 + 1), entry.providerStatus ?? 200)
    }
    trace.push({
      method: init?.method ?? 'GET',
      url: String(input),
      headers: captureHeaders(init?.headers),
      body: init?.body === undefined ? null : String(init.body),
    })
    if (entry.caseId === 'quote-aborted') {
      abortController?.abort(new Error('caller cancelled'))
      throw new DOMException('aborted', 'AbortError')
    }
    if (timeout) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('aborted', 'AbortError')),
          { once: true },
        )
      })
    }
    if (body === null && entry.providerStatus === null) {
      throw new Error(`fixture ${entry.caseId} must not reach provider`)
    }
    return response(body ?? '', entry.providerStatus ?? 200)
  }
  const config = {
    ...(entry.config ?? {}),
    fetch,
    ...(timeout ? { timeoutMs: 1 } : {}),
  }
  const client = createMayanSwiftV2BridgeClient(config)
  let outcome: Record<string, unknown>
  try {
    let value: unknown
    if (entry.method === 'quote') {
      if (entry.caseId === 'quote-aborted') {
        abortController = new AbortController()
        value = await client.quoteExactInput(entry.request as never, {
          signal: abortController.signal,
        })
      } else {
        const pending = client.quoteExactInput(entry.request as never)
        if (timeout) {
          const settled = pending.then(
            (result) => ({ kind: 'success' as const, result }),
            (error: unknown) => ({ kind: 'error' as const, error }),
          )
          await vi.advanceTimersByTimeAsync(2)
          const result = await settled
          if (result.kind === 'error') throw result.error
          value = result.result
        } else {
          value = await pending
        }
      }
    } else if (entry.method === 'build') {
      const baseQuote = entry.quoteCaseId === null ? undefined : quotes.get(entry.quoteCaseId)
      const quote = baseQuote === undefined
        ? undefined
        : applyQuoteMutation(baseQuote, entry.quoteMutation)
      value = await client.buildUnsigned({
        ...(entry.request as object),
        quote,
      } as never)
    } else {
      value = await client.getStatus(entry.request as never)
    }
    outcome = { kind: 'success', value: clone(value) }
  } catch (error) {
    if (error instanceof BridgeError) {
      outcome = {
        kind: 'sdk-error',
        code: error.code,
        message: error.message,
        ...(error.status === undefined ? {} : { status: error.status }),
      }
    } else {
      outcome = { kind: 'transport-error', sourcePreserved: true }
    }
  } finally {
    client.close()
  }
  return { outcome, trace }
}

export const replay = async (
  fixture: BridgeFixture,
): Promise<ReadonlyMap<string, FixtureRun>> => {
  const quotes = await loadBaseQuotes(fixture)
  const runs = new Map<string, FixtureRun>()
  for (const entry of fixture.cases) {
    runs.set(entry.caseId, await runFixtureCase(entry, quotes))
  }
  return runs
}
