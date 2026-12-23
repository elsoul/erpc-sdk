import { describe, expect, it } from 'vitest'
import {
  createErpcClient,
  ErpcConfigError,
  ErpcHttpError,
  ErpcInvalidResponseError,
  ErpcJsonRpcError,
  SUI_GRPC_WEB_CONTENT_TYPE,
  SUI_GRPC_WEB_METHODS,
  type ErpcClient,
  type SuiRpcV2,
} from '../src'
import { SUI_ENUMS, SUI_MESSAGES } from '../src/generated/sui_rpc_v2'
import { decodeMessage, encodeMessage, type SuiField } from '../src/transport/sui-codec'
import { SuiReader } from '../src/transport/sui-proto'
import vectors from '../../../registry/fixtures/sui-rpc-v2-vectors.json'

const bytes = (hex: string): Uint8Array<ArrayBuffer> => Uint8Array.from(Buffer.from(hex, 'hex'))
const hex = (value: Uint8Array): string => Buffer.from(value).toString('hex')

/** The vector's JSON form of a message as this package returns it. */
const native = (name: string, value: object): Record<string, unknown> => {
  const fields: readonly SuiField[] = SUI_MESSAGES[name as keyof typeof SUI_MESSAGES]
  return Object.fromEntries(Object.entries(value).map(([snake, item]) => {
    const key = snake.replace(/_([a-z0-9])/gu, (_match, letter: string) => letter.toUpperCase())
    const [, , type, ref = '', kind] = fields.find((field) => field[1] === key) as SuiField
    const one = (entry: unknown): unknown =>
      type === 'message' ? native(ref, entry as object)
        : type === 'bytes' ? new Uint8Array(Buffer.from(entry as string, 'base64'))
          : type === 'uint64' || type === 'int64' ? BigInt(entry as string)
            : entry
    if (kind === 'map') return [key, Object.fromEntries(Object.entries(item as object).map(([name, entry]) => [name, one(entry)]))]
    return [key, kind === 'repeated' ? (item as unknown[]).map(one) : one(item)]
  }))
}

const frame = (flag: number, payload: Uint8Array): Uint8Array => {
  const result = new Uint8Array(5 + payload.byteLength)
  result[0] = flag
  new DataView(result.buffer).setUint32(1, payload.byteLength, false)
  result.set(payload, 5)
  return result
}
const trailer = (text: string): Uint8Array => frame(0x80, new TextEncoder().encode(text))

const answer = (body: readonly Uint8Array[], init: ResponseInit = {}) => {
  const sent: { url: string; body: string; redirect: string | undefined }[] = []
  const client = createErpcClient({
    apiKey: 'sui-key',
    headers: { 'x-tenant': ' tenant-secret ' },
    fetch: async (input, request) => {
      sent.push({ url: String(input), body: hex(request?.body as unknown as Uint8Array), redirect: request?.redirect })
      return new Response(Buffer.concat(body), {
        status: 200,
        ...init,
        headers: { 'content-type': SUI_GRPC_WEB_CONTENT_TYPE, ...init.headers },
      })
    },
  })
  return { client, sent }
}

const call = (client: ErpcClient, name: string, message: unknown): Promise<unknown> =>
  (client.sui.grpc as unknown as Record<string, (message: unknown) => { send(): Promise<unknown> }>)[name]!(message).send()

const failure = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (error: unknown) => error)

describe('Sui RPC v2 messages', () => {
  it.each(vectors.cases.map((item, index) => [`${item.message} ${index}`, item] as const))('reads and writes %s', (_title, item) => {
    const value = native(item.message, item.value)
    expect(decodeMessage(item.message, bytes(item.hex))).toEqual(value)
    expect(hex(encodeMessage(item.message, value))).toBe(item.hex)
  })

  it.each([
    ['skips a field it does not know', 'FieldMask', '0a01612801', { paths: ['a'] }],
    ['keeps the last member of a oneof', 'CleverError', '2a01613201ff', { raw: new Uint8Array([255]) }],
    ['reads repeated numbers one by one', 'AllowedProposers', '10011002', { proposers: [1, 2] }],
    ['reads repeated numbers packed', 'AllowedProposers', '12020102', { proposers: [1, 2] }],
    ['merges a message sent in two parts', 'GetTransactionRequest', '1203' + '0a0161' + '1203' + '0a0162', { readMask: { paths: ['a', 'b'] } }],
    ['merges a map value sent in two parts', 'Struct', '0a13' + '0a016b' + '120632040a022001'.repeat(2), { fields: { k: { listValue: { values: [{ boolValue: true }, { boolValue: true }] } } } }],
    ['keeps an enum number it does not know', 'UserSignature', '10e707', { scheme: 999 }],
    ['fills the fields that have no presence', 'Timestamp', '', { seconds: 0n, nanos: 0 }],
  ])('%s', (_title, message, payload, value) => {
    expect(decodeMessage(message, bytes(payload))).toEqual(value)
  })

  it.each([
    ['a truncated length', 'FieldMask', '0aff'],
    ['a wrong wire type', 'FieldMask', '0801'],
    ['a wrong wire type in a map entry', 'Struct', '0a021001'],
    ['bytes that are not UTF-8', 'FieldMask', '0a01ff'],
    ['more than 1,048,576 messages', 'ListValue', '0a00'.repeat((1 << 20) + 1)],
    ['more than 1,048,576 bytes values', 'Publish', '0a00'.repeat((1 << 20) + 1)],
  ])('refuses %s', (_title, message, payload) => {
    const decode = () => decodeMessage(message, bytes(payload))
    expect(decode).toThrow(ErpcInvalidResponseError)
  })

  it('reads nested messages without copying the response', () => {
    let payload = new Uint8Array(4 << 20)
    for (let level = 0; level < 51; level += 1) {
      const length = payload.byteLength
      payload = Uint8Array.from(Buffer.concat([Uint8Array.of(0x0a, length & 127 | 128, length >> 7 & 127 | 128, length >> 14 & 127 | 128, length >> 21), payload]))
    }
    const before = process.memoryUsage().arrayBuffers
    const allocated = (reader: SuiReader, level: number): number => {
      const { field, wire } = reader.key()
      if (level < 50) return reader.nested((child) => allocated(child, level + 1))
      reader.skip(wire, field)
      return process.memoryUsage().arrayBuffers - before
    }
    expect(allocated(new SuiReader(payload), 0)).toBeLessThan(payload.byteLength)
  })

  it('refuses a map key that is not text and a message that contains itself', () => {
    expect(() => encodeMessage('Struct', { fields: { '\ud800': {} } })).toThrow('Sui Struct.fields key must be a well-formed string')
    const loop: Record<string, unknown> = {}
    loop.listValue = { values: [loop] }
    expect(() => encodeMessage('Value', loop)).toThrow('must be nested at most 100 deep')
  })
})

describe('Sui message methods', () => {
  const pairs = vectors.methods.map((method) => {
    const find = (side: string) => vectors.cases.find((item) => item.wireOperation === method.wireOperation && item.side === side)!
    return [method.publicOperation, method, find('request'), find('response')] as const
  })

  it.each(pairs)('%s posts its message once and returns the whole response', async (name, method, request, response) => {
    const { client, sent } = answer([frame(0, bytes(response.hex)), trailer('grpc-status: 0\r\n')])
    await expect(call(client, name, native(request.message, request.value)))
      .resolves.toEqual(native(response.message, response.value))
    expect(sent).toEqual([{
      url: `https://sui.erpc.global${method.wireOperation}`,
      body: hex(frame(0, bytes(request.hex))),
      redirect: 'manual',
    }])
    client.close()
  })

  it('lists the 19 documented paths once each', () => {
    expect(new Set(SUI_GRPC_WEB_METHODS).size).toBe(19)
    expect(SUI_GRPC_WEB_METHODS).toHaveLength(19)
    for (const { wireOperation } of vectors.methods) expect(SUI_GRPC_WEB_METHODS).toContain(wireOperation)
  })

  it('refuses a request that does not fit its message before sending', () => {
    const { client, sent } = answer([])
    for (const [name, message, path] of [
      ['getTransaction', { digests: 'a' }, 'GetTransactionRequest'],
      ['getTransaction', { digest: 1 }, 'GetTransactionRequest.digest'],
      ['getTransaction', { digest: '\ud800' }, 'GetTransactionRequest.digest'],
      ['getCheckpoint', { sequenceNumber: 1n, digest: 'a' }, 'GetCheckpointRequest'],
      ['getCheckpoint', { sequenceNumber: 1n << 64n }, 'GetCheckpointRequest.sequenceNumber'],
      ['getCheckpoint', { sequenceNumber: 2 ** 53 }, 'GetCheckpointRequest.sequenceNumber'],
      ['executeTransaction', { signatures: [{ scheme: 'NO_SUCH_SCHEME' }] }, 'ExecuteTransactionRequest.signatures[0].scheme'],
      ['executeTransaction', undefined, 'ExecuteTransactionRequest'],
    ] as const) {
      const error = (() => { try { return call(client, name, message) } catch (caught) { return caught } })()
      expect(error).toBeInstanceOf(ErpcConfigError)
      expect((error as Error).message).toContain(`Sui ${path} must be`)
    }
    expect(sent).toHaveLength(0)
    client.close()
  })

  it('refuses an object version that is no uint64 before sending', () => {
    const { client, sent } = answer([])
    for (const version of [-1n, 1n << 64n, 1 as never]) {
      expect(() => client.sui.grpc.getObject('0x5', version), String(version))
        .toThrow(new ErpcConfigError('Sui object version is invalid'))
    }
    expect(() => client.sui.grpc.getObject('0x5', (1n << 64n) - 1n)).not.toThrow()
    expect(sent).toHaveLength(0)
    client.close()
  })

  const status = 'grpc-status: 5\r\ngrpc-message: no%20object for sui-key, tenant-secret%20or%20%E2%9C%93\r\n'
  it.each([
    ['the trailer after a message', [frame(0, new Uint8Array()), trailer(status)], {}],
    ['a trailer alone', [trailer(status)], {}],
    ['the HTTP headers', [], { 'grpc-status': '5', 'grpc-message': 'no%20object for sui-key, tenant-secret%20or%20%E2%9C%93' }],
  ] as const)('raises the server error of %s once, without a credential', async (_title, body, headers) => {
    const { client, sent } = answer(body, { headers })
    const { grpc } = client.sui
    for (const request of [
      grpc.getTransaction({ digest: 'a' }),
      grpc.getServiceInfo(),
      grpc.getObject('0x5'),
      grpc.getBalance('0x5', '0x2::sui::SUI'),
    ]) {
      const error = await failure(request.send())
      expect(error).toBeInstanceOf(ErpcJsonRpcError)
      expect(error).toMatchObject({ rpcCode: 5, message: 'no object for [REDACTED], [REDACTED] or ✓' })
    }
    expect(sent).toHaveLength(4)
    client.close()
  })

  it('refuses a server error in the HTTP headers that is over 8 KiB', async () => {
    const { client } = answer([], { headers: { 'grpc-status': '5', 'grpc-message': 'a'.repeat(8193) } })
    await expect(client.sui.grpc.getTransaction({ digest: 'a' }).send()).rejects.toBeInstanceOf(ErpcInvalidResponseError)
    client.close()
  })

  it('sends a transaction once when the endpoint answers 502', async () => {
    const { client, sent } = answer([], { status: 502 })
    const request: SuiRpcV2.ExecuteTransactionRequest = { transaction: { bcs: { value: new Uint8Array([1]) } } }
    await expect(client.sui.grpc.executeTransaction(request).send()).rejects.toEqual(new ErpcHttpError(502))
    expect(sent).toHaveLength(1)
    client.close()
  })
})

it('names every enum value once', () => {
  for (const values of Object.values(SUI_ENUMS)) expect(new Set(Object.values(values)).size).toBe(Object.keys(values).length)
})
