import { inspect } from 'node:util'
import { expect, it } from 'vitest'
import { createErpcClient, createErpcCloudClient } from '../src'
import { RestTransport } from '../src/transport/rest'

const NAME = 'alice'
const PASSWORD = 'p@ss/wörd-1'
// `%69` and `%2D` need no escape, so the login as written is one more form of it.
const LOGIN = 'al%69ce:p%40ss%2Fw%C3%B6rd%2D1'
const URL_WITH_LOGIN = `https://${LOGIN}@gateway.example/tenant`
const basic = (login: string) => `Basic ${Buffer.from(login).toString('base64')}`
/**
 * What an endpoint may say of the login: each part, and the header with both. `ws` decodes
 * the login for the header, and the WebSocket of Node.js does not.
 */
const WORDS = [basic(`${NAME}:${PASSWORD}`), basic(LOGIN), NAME, PASSWORD, ...LOGIN.split(':')].join(', ')
const HIDDEN = 'Basic [REDACTED], Basic [REDACTED], [REDACTED], [REDACTED], [REDACTED], [REDACTED]'

const refusal = (body: unknown) => JSON.stringify({
  jsonrpc: '2.0', id: (JSON.parse(String(body)) as { id: number }).id, error: { code: -1, message: WORDS },
})

it('sends the login of a URL, and shows it nowhere', async () => {
  const sent: string[] = []
  class Socket extends EventTarget {
    readyState = 1
    constructor(url: string) {
      super()
      sent.push(url)
      queueMicrotask(() => this.dispatchEvent(new Event('open')))
    }
    close() {}
    send(body: string) {
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: refusal(body) })))
    }
  }
  const settings = {
    endpoint: URL_WITH_LOGIN,
    // The `fetch` of Node.js and of browsers refuses such a URL. That of a package may take it.
    fetch: (async (url: URL, init: RequestInit) => {
      sent.push(String(url))
      return init.method === 'GET'
        ? new Response(JSON.stringify({ message: WORDS }), { status: 403 })
        : new Response(refusal(init.body))
    }) as typeof globalThis.fetch,
  }
  const client = createErpcClient({
    ...settings,
    apiKey: 'key',
    avalancheEndpoint: URL_WITH_LOGIN,
    baseEndpoint: URL_WITH_LOGIN,
    accountEndpoint: URL_WITH_LOGIN,
    userEndpoint: URL_WITH_LOGIN,
    webSocket: Socket as unknown as typeof WebSocket,
  })
  const cloud = createErpcCloudClient({ ...settings, accessToken: 'token' })
  const { account, avalanche, base, bitcoin, ethereum, solana, usage } = client

  const calls = [
    () => solana.rpc.getSlot().send(),
    () => ethereum.rpc.eth_chainId().send(),
    () => avalanche.rpc.eth_chainId().send(),
    () => avalanche.pChain.getHeight().send(),
    () => base.rpc.eth_chainId().send(),
    () => bitcoin.rpc.getBlockCount().send(),
    () => account.getTokenBalance(),
    () => usage.getMonthlyApiKeyUsage(),
    () => cloud.usage.getMonthlyApiKeyUsage(),
    ...[solana, ethereum, avalanche, base].map(({ subscriptions }) => () => subscriptions.rpc.raw('a').send()),
  ]
  for (const call of calls) {
    const { message } = await call().then(() => new Error('no error'), (error: Error) => error)
    expect(message.replace('ERPC request failed with HTTP 403: ', '')).toBe(HIDDEN)
  }
  expect(sent).toHaveLength(calls.length)
  for (const url of sent) expect(url).toContain(`//${LOGIN}@gateway.example/`)

  expect(solana.rpc.endpoint).toBe('https://gateway.example/tenant')
  expect(ethereum.subscriptions.rpc.endpoint).toBe('wss://gateway.example/tenant/eth')
  expect(base.subscriptions.rpc.endpoint).toBe('wss://gateway.example/tenant/')
  const rest = new RestTransport({ ...settings, endpoint: new URL(URL_WITH_LOGIN), headers: {}, timeoutMs: 1 })
  expect(rest.endpoint).toBe('https://gateway.example/tenant')
  const printed = inspect([client, cloud], { depth: null, getters: true, showHidden: true })
  expect(printed).toContain('gateway.example')
  expect(printed).not.toMatch(/alice|al%69ce|w%C3%B6rd/u)
  client.close()
})
