import { expect, it } from 'vitest'
import { bridgeSdk } from './bridge_cases'
import { readFixture, runLocalCase } from './bridge_local_cases'

it('gives a BridgeError for a source swap endpoint that it cannot use', async () => {
  const fixture = await readFixture()
  const entry = fixture.cases.find(({ caseId }) => caseId === 'prepare-eurc-solana-to-ethereum')!
  const quotes = new Map(fixture.quotes.map((one) => [one.quoteId, one.normalizedQuote]))
  for (const sourceSwapEndpoint of [
    'http://swap.example', 'swap.example', 'https://name:password@swap.example', '', null,
  ]) {
    const config = { localBuild: { sourceSwapEndpoint } }
    const { outcome } = await runLocalCase(fixture, { ...entry, config }, quotes, new Map())
    expect(outcome).toMatchObject({ kind: 'sdk-error', code: 'BRIDGE_LOCAL_PLAN_INVALID' })
  }
})

it('gives a BridgeError for a request that is no object, or that JSON cannot hold', async () => {
  const client = bridgeSdk.createMayanSwiftV2BridgeClient()
  for (const request of [undefined, null, { orderNonce: 1n }]) {
    await expect(client.prepareSourceSwap(request as never))
      .rejects.toMatchObject({ name: 'BridgeError', code: 'BRIDGE_LOCAL_PLAN_INVALID' })
    await expect(client.buildLocalUnsigned(request as never))
      .rejects.toMatchObject({ name: 'BridgeError', code: 'BRIDGE_LOCAL_BUILD_INVALID' })
  }
})
