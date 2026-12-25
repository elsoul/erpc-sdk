import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'

import { describe, expect, it } from 'vitest'

import {
  createErpcClient,
  DEX_CHAIN_IDS,
  pools,
  SWAP_QUOTE_ERROR_MESSAGES,
  TOKEN_CHAIN_IDS,
  tokens,
  type ErpcClientConfig,
  type ErpcTransportError,
  type ExactInputQuoteRequest,
  type SwapQuoteError,
} from '../src'

const KEY = 'erpc-test-credential'
const HEADER = 'header-credential'
const NODE = 'https://node.example/v2/long-secret'

type Client = ReturnType<typeof createErpcClient>
type Answer = (url: string) => Response

/** A call of each transport, with the settings for an own node and for ERPC at `NODE`. */
const transports: ReadonlyArray<readonly [
  name: string,
  call: (client: Client) => Promise<unknown>,
  hosted: ErpcClientConfig,
  own: ErpcClientConfig | undefined,
]> = [
  ['Solana', (client) => client.solana.rpc.getSlot().send(), { endpoint: NODE }, { solanaRpc: { httpUrl: NODE } }],
  ['EVM', (client) => client.ethereum.rpc.eth_blockNumber().send(), { endpoint: NODE }, { ethereumRpc: { httpUrl: NODE } }],
  ['Bitcoin', (client) => client.bitcoin.rpc.getBlockCount().send(), { endpoint: NODE }, { bitcoinRpc: { httpUrl: NODE } }],
  ['NEAR', (client) => client.near.rpc.status().send(), { nearEndpoint: NODE }, { nearRpc: { httpUrl: NODE } }],
  ['TRON', (client) => client.tron.wallet.getNowBlock().send(), { tronEndpoint: NODE }, { tronHttp: { httpUrl: NODE } }],
  ['Sui', (client) => client.sui.grpc.getServiceInfo().send(), { suiEndpoint: NODE }, { suiGrpcWeb: { baseUrl: NODE } }],
  ['REST', (client) => client.usage.getMonthlyApiKeyUsage(), { userEndpoint: NODE }, undefined],
]

const failure = async (
  call: (client: Client) => Promise<unknown>,
  answer: Answer,
  config: ErpcClientConfig = { apiKey: KEY, headers: { 'x-team': HEADER } },
) => {
  const client = createErpcClient({
    ...config,
    fetch: (async (url: URL | string) => answer(String(url))) as typeof globalThis.fetch,
  })
  return call(client).then(() => undefined, (error: unknown) => error)
}

describe('what an error says about a failed request', () => {
  it.each(transports)('%s gives the reason of an HTTP refusal and the time to wait', async (_, call) => {
    const error = await failure(call, () => new Response(
      JSON.stringify({ message: `\u26A0\uFE0F Unauthorized API KEY ${KEY} ${HEADER}` }),
      { status: 429, headers: { 'retry-after': '3' } },
    ))
    expect(error).toMatchObject({
      name: 'ErpcHttpError',
      status: 429,
      reason: 'Unauthorized API KEY [REDACTED] [REDACTED]',
      retryAfterMs: 3_000,
      message: 'ERPC request failed with HTTP 429: Unauthorized API KEY [REDACTED] [REDACTED]',
    })
  })

  // Any part of the URL of an own node may be a secret. In the URL of ERPC, a short part
  // is a route.
  it.each(transports)('%s hides the parts of a URL that may be secrets', async (_, call, hosted, own) => {
    const reason = async (config: ErpcClientConfig) => {
      const answer = () => new Response('{"message":"v2 long-secret"}', { status: 500 })
      return (await failure(call, answer, config) as { reason?: string }).reason
    }
    expect(await reason({ apiKey: KEY, ...hosted })).toBe('v2 [REDACTED]')
    if (own) expect(await reason(own)).toBe('[REDACTED] [REDACTED]')
  })

  it('hides the API key in each form that a URL gives it', async () => {
    const key = 'erpc test/credential!'
    const forms = [key, encodeURIComponent(key), new URLSearchParams([['', key]]).toString().slice(1)]
    expect(new Set(forms).size).toBe(3)
    const answer = () => new Response(JSON.stringify({ message: forms.join(', ') }), { status: 500 })
    expect(await failure(transports[0]![1], answer, { apiKey: key }))
      .toMatchObject({ reason: '[REDACTED], [REDACTED], [REDACTED]' })
  })

  it.each(transports)('%s says to check the RPC key after HTTP 401', async (name, call, _hosted, own) => {
    const message = async (status: number, body: string, config?: ErpcClientConfig) =>
      (await failure(call, () => new Response(body, { status }), config) as Error).message
    const refused = '{"message":"Unauthorized."}'
    // Account data takes another kind of key, and an own node may take none.
    const plain = 'ERPC request failed with HTTP 401: Unauthorized.'
    expect(await message(401, refused)).toBe(name === 'REST'
      ? plain
      : 'ERPC request failed with HTTP 401: Unauthorized; check the RPC key')
    expect(await message(403, refused)).toBe('ERPC request failed with HTTP 403: Unauthorized.')
    if (!own) return
    expect(await message(401, refused, own)).toBe(plain)
    expect(await message(401, '')).toBe('ERPC request failed with HTTP 401; check the RPC key')
  })

  // The catalog has no pool on Base, so a caller has no ID to pass.
  const base = { chainId: TOKEN_CHAIN_IDS.baseMainnet, poolDefinitionId: '' }

  it.each([
    ['Swap token standard is unsupported; pass WETH for ETH, and WAVAX for AVAX', { inputTokenDeploymentId: tokens.ethereum.ETH }],
    ['Swap chain is unsupported; quotes work on Ethereum and Avalanche C-Chain', base],
    ['Swap request is invalid: rpc', { ...base, rpc: 'long-secret' }],
    // The text has no key that may be something else than a name.
    ['Swap request is invalid', { 'https://node.example/long-secret': '' }],
    ['Swap request is invalid', { ['x'.repeat(65)]: '' }],
    ['Swap request is invalid: freshness', { freshness: { 'long-secret': 60 } }],
    ['Swap request is invalid: chainId', { chainId: ' long-secret' }],
    ['Swap request is invalid: poolDefinitionId', { poolDefinitionId: 'long secret', amountIn: 'long-secret' }],
    ['Swap request is invalid: inputTokenDeploymentId', { inputTokenDeploymentId: '' }],
    ['Swap request is invalid: outputTokenDeploymentId', { outputTokenDeploymentId: undefined }],
    ['Swap request is invalid: amountIn', { amountIn: '0.5', freshness: {} }],
    ['Swap request is invalid: amountIn', { amountIn: 1, freshness: { maxBlockLag: -1 } }],
    ['Swap request is invalid: amountIn', { amountIn: String(1n << 256n) }],
    ['Swap request is invalid: freshness', { freshness: 60 }],
    ['Swap request is invalid: freshness.maxAge', { freshness: { maxAge: 60 } }],
    ['Swap request is invalid: freshness.maxBlockAgeSeconds', { freshness: { maxBlockAgeSeconds: 86_401 } }],
    ['Swap request is invalid: freshness.maxBlockLag', { freshness: { maxBlockLag: '3' } }],
    ['Swap request is invalid: freshness.maxClockSkewSeconds', { freshness: { maxClockSkewSeconds: undefined } }],
  ])('says what to change in a quote: %s', async (text, change) => {
    const request = {
      chainId: DEX_CHAIN_IDS.ethereum,
      poolDefinitionId: pools.ethereum.UNISWAP_V2_USDC_WETH,
      inputTokenDeploymentId: tokens.ethereum.WETH,
      outputTokenDeploymentId: tokens.ethereum.USDC,
      amountIn: '1',
      ...change,
    } as ExactInputQuoteRequest
    const error = await failure((client) => client.swap.quoteExactInput(request), () => new Response()) as SwapQuoteError
    expect(error.message).toBe(text)
    expect(error.stack).toContain(text)
    // The message of the code is the same as before.
    expect(text.startsWith(SWAP_QUOTE_ERROR_MESSAGES[error.code])).toBe(true)
    expect(SWAP_QUOTE_ERROR_MESSAGES[error.code]).not.toMatch(/[;:]/u)
  })

  it.each([
    ['{"error":"Unauthorized"}', 'Unauthorized'],
    ['{"error":{"code":-32000,"message":"Upstream\\nfailed"}}', 'Upstream failed'],
    [JSON.stringify({ message: 'x'.repeat(400) }), 'x'.repeat(300)],
    ['<html>Bad gateway</html>', undefined],
    ['{"error":{"code":1}}', undefined],
    [JSON.stringify({ message: 'late', padding: 'x'.repeat(70_000) }), undefined],
    ['null', undefined],
  ])('reads %.40s', async (body, reason) => {
    const error = await failure(transports[0]![1], () => new Response(body, { status: 502 }))
    expect(error).toMatchObject({ status: 502 })
    expect((error as { reason?: string }).reason).toBe(reason)
  })

  it('does not wait for the text of a refusal that never ends', async () => {
    const error = await failure(transports[2]![1], () => new Response(new ReadableStream(), { status: 503 }))
    expect(error).toMatchObject({ status: 503, message: 'ERPC request failed with HTTP 503' })
  })

  it('reads the answer of a fetch that is not a web Response', async () => {
    const refusal = (text: () => Promise<string>) =>
      failure(transports[2]![1], () => ({ ok: false, status: 502, body: {}, text }) as unknown as Response)
    expect(await refusal(async () => '{"error":"Bad gateway"}')).toMatchObject({ status: 502, reason: 'Bad gateway' })
    const plain = { status: 502, message: 'ERPC request failed with HTTP 502' }
    expect(await refusal(async () => JSON.stringify({ error: 'late', padding: 'x'.repeat(70_000) }))).toMatchObject(plain)
    expect(await refusal(() => new Promise(() => undefined))).toMatchObject(plain)
  })

  it.each([
    ['dns', 'EAI_AGAIN'],
    ['unreachable', 'EHOSTUNREACH'],
    ['closed', 'UND_ERR_SOCKET'],
    ['tls', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'],
    ['tls', 'DEPTH_ZERO_SELF_SIGNED_CERT'],
    ['tls', 'EPROTO'],
    [undefined, 'EMFILE'],
  ])('gives the reason %s for %s', async (reason, code) => {
    const error = await failure(transports[0]![1], () => { throw Object.assign(new Error(code), { code }) })
    expect((error as { reason?: string }).reason).toBe(reason)
  })

  it.each([
    ['Network connection lost.', 'closed'],
    [`Network connection lost. ${KEY}`, undefined],
  ])('reads the text of Cloudflare Workers, which gives no code: %s', async (text, reason) => {
    const error = await failure(transports[0]![1], () => { throw new Error(text) })
    expect((error as { reason?: string }).reason).toBe(reason)
    expect((error as Error).message).not.toContain(KEY)
  })

  it('names why a connection failed, without the text of the cause', async () => {
    const cause = Object.assign(new Error(`getaddrinfo ENOTFOUND ${KEY}`), { code: 'ENOTFOUND' })
    const lookup = await failure(transports[0]![1], () => { throw new TypeError('fetch failed', { cause }) })
    expect(lookup).toMatchObject({ reason: 'dns', message: 'Unable to reach ERPC: the host name was not found' })
    expect((lookup as Error).cause).toBeUndefined()

    const server = createServer((request) => { request.socket.destroy() })
    server.on('clientError', (_, socket) => { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n') })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const { port } = server.address() as AddressInfo
    const reason = (scheme: string) =>
      createErpcClient({ ethereumRpc: { httpUrl: `${scheme}://127.0.0.1:${port}/` } })
        .ethereum.rpc.eth_blockNumber().send().then(
          () => undefined,
          (error: { reason?: string }) => error.reason,
        )
    expect(await reason('http')).toBe('closed')
    expect(await reason('https')).toBe('tls')
    await new Promise((resolve) => { server.close(resolve) })
    expect(await reason('http')).toBe('refused')
  })
})

/** The package has no types of its own. */
const ws = createRequire(import.meta.url)('ws')
const classOf = (name: string) => (name === 'ws' ? ws : globalThis.WebSocket) as typeof WebSocket

describe('what an error says about a WebSocket that does not connect', () => {
  const CONNECT = 'Unable to connect to ERPC WebSocket'
  // The URL of another provider may have an `api-key` too.
  const own = (webSocketUrl: string) =>
    ({ solanaRpc: { httpUrl: NODE, webSocketUrl: `${webSocketUrl}?api-key=own-credential` } })
  const OWN = own(NODE.replace('http', 'ws'))

  const subscribe = async (config: ErpcClientConfig) => {
    const { solana } = createErpcClient(config)
    const error: unknown = await solana.subscriptions.slotSubscribe(() => {}).catch((thrown: unknown) => thrown)
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/long-secret|[a-z]+-credential/u)
    expect(error).toMatchObject({ code: 'ERPC_TRANSPORT', name: 'ErpcTransportError' })
    expect((error as Error).cause).toBeUndefined()
    return error as ErpcTransportError
  }

  /** A class that tells of `error` in its event, as that of the `ws` package does, or throws it. */
  const failing = (error?: Error, throws = false) => class extends EventTarget {
    constructor(url: string | URL) {
      super()
      if (error) error.message += ` ${String(url)}`
      if (throws) throw error as Error
      queueMicrotask(() => this.dispatchEvent(Object.assign(new Event('error'), { error })))
    }
  } as unknown as typeof WebSocket

  it.each([
    ['closed', 'ECONNRESET', 'the connection was closed before the answer was complete'],
    ['dns', 'ENOTFOUND', 'the host name was not found'],
    ['refused', 'ECONNREFUSED', 'the connection was refused'],
    ['tls', 'EPROTO', 'the TLS connection failed'],
    ['unreachable', 'EHOSTUNREACH', 'the network is unreachable'],
  ])('gives the reason %s when the WebSocket class says it', async (reason, code, words) => {
    for (const throws of [false, true]) {
      const webSocket = failing(Object.assign(new Error(code), { code }), throws)
      expect(await subscribe({ apiKey: KEY, webSocket })).toMatchObject({ reason, message: `${CONNECT}: ${words}` })
    }
  })

  it('says how to check the key when nothing says why, and only for a key of ERPC', async () => {
    for (const webSocket of [failing(), failing(new Error('Bad handshake'))]) {
      const hosted = await subscribe({ apiKey: KEY, webSocket })
      expect(hosted.message).toBe(`${CONNECT}; check the RPC key with an HTTP call`)
      expect(hosted.reason).toBeUndefined()
      for (const config of [OWN, { ...OWN, apiKey: KEY }]) {
        expect((await subscribe({ ...config, webSocket })).message).toBe(CONNECT)
      }
    }
  })

  it.each([
    ['Node.js', 401, true, '; check the RPC key with an HTTP call'],
    ['Node.js', 401, false, ''],
    ['ws', 401, true, ': HTTP 401; check the RPC key'],
    ['ws', 401, false, ': HTTP 401'],
    ['ws', 403, true, ': HTTP 403'],
  ])('gives what the WebSocket of %s says about HTTP %i, with an RPC key of ERPC: %s', async (name, status, hosted, words) => {
    const server = createServer()
    server.on('upgrade', (_request, socket) => { socket.end(`HTTP/1.1 ${status} Refused\r\n\r\n`) })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const host = `127.0.0.1:${(server.address() as AddressInfo).port}`
    const config = hosted ? { apiKey: KEY, endpoint: `http://${host}` } : own(`ws://${host}/`)
    const error = await subscribe({ ...config, webSocket: classOf(name) })
    expect(error.message).toBe(CONNECT + words)
    expect(error.httpStatus).toBe(name === 'ws' ? status : undefined)
    // Printed, an error without a status looks as it did.
    expect('httpStatus' in error).toBe(name === 'ws')
    expect(error.reason).toBeUndefined()
    await new Promise((resolve) => { server.close(resolve) })
  })

  it.each(['Node.js', 'ws'])('says that the time is over when the server does not answer, with the WebSocket of %s', async (name) => {
    const server = createServer()
    server.on('upgrade', (_request, socket) => { socket.on('end', () => socket.end()).resume() })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const { solana } = createErpcClient({
      ...own(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/`), timeoutMs: 100, webSocket: classOf(name),
    })
    await expect(solana.subscriptions.slotSubscribe(() => {}))
      .rejects.toMatchObject({ name: 'ErpcTimeoutError', timeoutMs: 100 })
    await new Promise((resolve) => { server.close(resolve) })
  })
})

it.each(['Node.js', 'ws'])('says why the server has closed a connection, with the WebSocket of %s', async (name) => {
  const server = new ws.WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  server.on('connection', (socket: WebSocket & { terminate(): void }) => {
    socket.addEventListener('message', ({ data }) => {
      const { id, method, params } = JSON.parse(data)
      if (method === 'slotSubscribe') socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: 7 }))
      else if (method === 'cut') socket.terminate()
      else socket.close(...params as [number, string])
    })
  })
  const { solana: { subscriptions } } = createErpcClient({
    apiKey: KEY, endpoint: `http://127.0.0.1:${server.address().port}`, webSocket: classOf(name),
  })
  const reason = `Tokens used up:\n add some at https://erpc.example/?key=${KEY}`
  for (const [method, params, words, closeCode] of [
    ['close', [1008, reason], ' with code 1008: Tokens used up: add some at https://erpc.example/?key=[REDACTED]', 1008],
    ['close', [1013], ' with code 1013', 1013],
    ['close', [], '', undefined],
    ['cut', [], '', undefined],
  ] as const) {
    const open = await subscriptions.slotSubscribe(() => {})
    expect(open.error).toBeUndefined()
    const error: unknown = await subscriptions.rpc.raw(method, params).send().catch((thrown: unknown) => thrown)
    expect(error).toMatchObject({ code: 'ERPC_TRANSPORT', message: `ERPC WebSocket connection closed${words}` })
    expect((error as ErpcTransportError).closeCode).toBe(closeCode)
    // Printed, an error without a code looks as it did.
    expect('closeCode' in (error as object)).toBe(closeCode !== undefined)
    await open.closed
    expect(open.error).toBe(error)
  }
  const last = await subscriptions.slotSubscribe(() => {})
  subscriptions.close()
  await last.closed
  expect(last.error).toBeUndefined()
  server.close()
})
