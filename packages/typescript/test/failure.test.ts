import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { describe, expect, it } from 'vitest'

import { createErpcClient } from '../src'

const KEY = 'erpc-test-credential'
const HEADER = 'header-credential'

type Client = ReturnType<typeof createErpcClient>
type Answer = (url: string) => Response

const transports: ReadonlyArray<readonly [string, (client: Client) => Promise<unknown>]> = [
  ['Solana', (client) => client.solana.rpc.getSlot().send()],
  ['EVM', (client) => client.ethereum.rpc.eth_blockNumber().send()],
  ['Bitcoin', (client) => client.bitcoin.rpc.getBlockCount().send()],
  ['NEAR', (client) => client.near.rpc.status().send()],
  ['TRON', (client) => client.tron.wallet.getNowBlock().send()],
  ['Sui', (client) => client.sui.grpc.getServiceInfo().send()],
  ['REST', (client) => client.usage.getMonthlyApiKeyUsage()],
]

const failure = async (call: (client: Client) => Promise<unknown>, answer: Answer) => {
  const client = createErpcClient({
    apiKey: KEY,
    headers: { 'x-team': HEADER },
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
