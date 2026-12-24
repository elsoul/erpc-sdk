import { expect, it } from 'vitest'
import { createErpcClient, SUI_GRPC_WEB_CONTENT_TYPE, type ErpcClient } from '../src'
import { readFixture, runLocalCase, type MayanSwiftV2SourceSwapPlan } from './bridge_local_cases'

const JSON_TYPE = 'application/json'
const OWN = 'text/html'
const headers = {
  Accept: OWN, 'Content-Type': OWN, Authorization: 'Basic own', 'x-note': 'first', 'X-Note': 'last',
}
const node = { httpUrl: 'https://node.example/', headers }

it.each<readonly [string, (client: ErpcClient) => Promise<unknown>, string, string, string]>([
  // These endpoints get the key in the URL, and the SDK has no `accept` for the first two.
  ['Solana', ({ solana }) => solana.rpc.getSlot().send(), OWN, JSON_TYPE, 'Basic own'],
  ['Base', ({ base }) => base.rpc.eth_chainId().send(), OWN, JSON_TYPE, 'Basic own'],
  ['NEAR', ({ near }) => near.rpc.status().send(), JSON_TYPE, JSON_TYPE, 'Basic own'],
  ['Bitcoin', ({ bitcoin }) => bitcoin.rpc.getBlockCount().send(), JSON_TYPE, JSON_TYPE, 'Bearer key'],
  ['Sui', ({ sui }) => sui.grpc.getServiceInfo().send(), SUI_GRPC_WEB_CONTENT_TYPE, SUI_GRPC_WEB_CONTENT_TYPE, 'Bearer key'],
  ['the account data', ({ account }) => account.getTokenBalance(), JSON_TYPE, OWN, 'Bearer key'],
  ['a node of your own', ({ ethereum }) => ethereum.rpc.eth_chainId().send(), JSON_TYPE, JSON_TYPE, 'Basic own'],
  ['a TRON node of your own', ({ tron }) => tron.wallet.getNowBlock().send(), JSON_TYPE, JSON_TYPE, 'Basic own'],
])('%s gets one header of each name', async (_, call, accept, contentType, authorization) => {
  let sent = new Headers()
  const client = createErpcClient({
    apiKey: 'key',
    ethereumRpc: node,
    tronHttp: node,
    headers,
    fetch: async (_url, init) => {
      sent = new Headers(init?.headers)
      return new Response(null, { status: 500 })
    },
  })
  await expect(call(client)).rejects.toMatchObject({ status: 500 })
  expect(Object.fromEntries(sent)).toMatchObject({
    accept, 'content-type': contentType, authorization, 'x-note': 'last',
  })
  client.close()
})

it.each(['ERPC', 'your own nodes'])('every chain of %s gets the headers of a `Headers` object, and no error shows them', async (host) => {
  const value = 'value-of-the-caller'
  // The types ask for a record. A JavaScript program may pass what `fetch` takes.
  const given = new Headers({ 'x-app': value }) as unknown as Record<string, string>
  const own = { httpUrl: 'https://node.example/', headers: given }
  const chains = Object.entries(createErpcClient({ apiKey: 'key' })).flatMap(([chain, { rpc }]) => rpc ? [chain] : [])
  const nodes = {
    ...Object.fromEntries(chains.map((chain) => [`${chain}Rpc`, own])),
    avalancheCRpc: own, tronHttp: own, suiGrpcWeb: { baseUrl: own.httpUrl, headers: given },
  }
  let sent: string | null = null
  const client = createErpcClient({
    apiKey: 'key',
    headers: given,
    fetch: async (_url, init) => {
      sent = new Headers(init?.headers).get('x-app')
      return Response.json({ message: `no access for ${value}` }, { status: 403 })
    },
    ...host === 'ERPC' ? {} : nodes,
  })
  const calls = {
    ...Object.fromEntries(chains.map((chain) => [chain, () => client[chain as 'base'].rpc.raw('a').send()])),
    sui: () => client.sui.grpc.getServiceInfo().send(),
    wallet: () => client.tron.wallet.getNowBlock().send(),
    account: () => client.account.getTokenBalance(),
  }
  for (const [name, call] of Object.entries(calls)) {
    const { message } = await call().then(() => new Error('no error'), (error: Error) => error)
    expect([name, sent, message]).toEqual([name, value, 'ERPC request failed with HTTP 403: no access for [REDACTED]'])
  }
})

// In JavaScript, `condition && headers` gives the first, and a variable of the environment the second.
it.each([['`false`', false], ['a text', 'text']])('a client that got %s for `headers` sends its requests', async (_what, headers) => {
  const { solana } = createErpcClient({
    apiKey: 'key', headers: headers as never, fetch: async () => new Response(null, { status: 500 }),
  })
  await expect(solana.rpc.getSlot().send()).rejects.toMatchObject({ status: 500 })
})

it('leaves it to the `fetch` of the caller to refuse a header', async () => {
  let sent: unknown
  const { ethereum } = createErpcClient({
    ethereumRpc: { ...node, headers: { Accept: OWN, 'x-note': 'two\nlines' } },
    fetch: async (_url, init) => {
      sent = init?.headers
      return new Response(null, { status: 500 })
    },
  })
  await expect(ethereum.rpc.eth_chainId().send()).rejects.toMatchObject({ status: 500 })
  expect(sent).toEqual({ accept: JSON_TYPE, 'content-type': JSON_TYPE, 'x-note': 'two\nlines' })
})

it('a node that a local bridge build reads gets one header of each name', async () => {
  const fixture = await readFixture()
  const find = (id: string | null) => fixture.cases.find(({ caseId }) => caseId === id)!
  const build = find('build-usdc-ethereum-to-solana')
  const plan = find(build.sourceSwapPlanRef)
  const { outcome, rpcTrace } = await runLocalCase(
    fixture,
    { ...build, config: { localBuild: { ethereumRpc: { httpUrl: 'https://ethereum-rpc.publicnode.com/', headers } } } },
    new Map(fixture.quotes.map(({ normalizedQuote, quoteId }) => [quoteId, normalizedQuote])),
    new Map([[plan.caseId, plan.expected.value as MayanSwiftV2SourceSwapPlan]]),
  )
  expect(outcome.kind).toBe('success')
  for (const request of rpcTrace) {
    expect(request.headers).toEqual({
      accept: JSON_TYPE, 'content-type': JSON_TYPE, authorization: 'Basic own', 'x-note': 'last',
    })
  }
})
