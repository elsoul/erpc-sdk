// Runs the shared check cases of the bridge. Each one changes documents that pass as they are:
// what the caller gives, or what the servers answer.
import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { bridgeSdk } from './bridge_cases'

const { BridgeError, createMayanSwiftV2BridgeClient } = bridgeSdk

const METHODS = {
  quote: 'quoteExactInput',
  build: 'buildUnsigned',
  status: 'getStatus',
  prepareSourceSwap: 'prepareSourceSwap',
  buildLocalUnsigned: 'buildLocalUnsigned',
} as const

interface Base {
  readonly baseId: string
  readonly method: keyof typeof METHODS
  readonly answers: readonly string[]
  readonly texts: Readonly<Record<string, string>>
}

interface CheckCase {
  readonly caseId: string
  readonly base: string
  readonly replace: readonly {
    readonly text: string
    readonly from: string
    readonly to: string
    readonly times?: number
  }[]
  readonly status?: number
  readonly expected: string
  readonly requests: number
}

interface CheckFixture {
  readonly nowSeconds: number
  readonly bases: readonly Base[]
  readonly cases: readonly CheckCase[]
}

const changedTexts = ({ texts }: Base, { caseId, replace }: CheckCase): Record<string, string> => {
  const changed = { ...texts }
  for (const { text, from, to, times = 1 } of replace) {
    const around = changed[text]?.split(from)
    if (around?.length !== 2) throw new Error(`${caseId}: ${text} does not have the text to replace once`)
    changed[text] = around.join(to.repeat(times))
  }
  return changed
}

/** What the client says to a case, and after how many requests. */
const run = async (base: Base, entry: CheckCase): Promise<{ answer: string, requests: number }> => {
  const texts = changedTexts(base, entry)
  const request = JSON.parse(texts.request!)
  if (texts.signedQuote !== undefined && request.quote !== null) {
    request.quote.rawSignedQuoteJson = texts.signedQuote
  }
  let requests = 0
  const answerNext = async () => {
    requests += 1
    const answer = base.answers[requests - 1]
    if (answer === undefined) throw new Error('one request too many')
    return new Response(texts[answer], { status: requests === entry.requests ? entry.status ?? 200 : 200 })
  }
  try {
    const client = createMayanSwiftV2BridgeClient({ ...JSON.parse(texts.config!), fetch: answerNext })
    const method = client[METHODS[base.method]] as (request: unknown) => Promise<unknown>
    await method.call(client, request)
    return { answer: 'success', requests }
  } catch (error) {
    return { answer: error instanceof BridgeError ? error.code : String(error), requests }
  }
}

it('gives the shared answer to every check case', async () => {
  const path = new URL('../../../registry/fixtures/mayan-swift-v2-check-cases.json', import.meta.url)
  const { nowSeconds, bases, cases } = JSON.parse(await readFile(path, 'utf8')) as CheckFixture
  vi.spyOn(Date, 'now').mockReturnValue(nowSeconds * 1000)
  const others: unknown[] = []
  for (const entry of cases) {
    const { answer, requests } = await run(bases.find(({ baseId }) => baseId === entry.base)!, entry)
    if (answer !== entry.expected || requests !== entry.requests) {
      others.push({ caseId: entry.caseId, answer, requests, expected: [entry.expected, entry.requests] })
    }
  }
  expect(others).toEqual([])
}, 60_000)
