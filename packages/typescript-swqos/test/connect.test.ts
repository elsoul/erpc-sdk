import { describe, expect, it } from 'vitest'
import {
  SWQOS_CONNECTIONS_PER_MINUTE,
  SwqosCheckError,
  SwqosConnectError,
  SwqosSendError,
} from '../src/index.js'
import { native } from '../src/native.js'
import {
  connectTo,
  delay,
  eventually,
  identityOf,
  makeKey,
  startEntry,
  vector,
  vectors,
} from './support.js'

async function connectError(run: Promise<unknown>): Promise<SwqosConnectError> {
  try {
    await run
  } catch (error) {
    expect(error).toBeInstanceOf(SwqosConnectError)
    return error as SwqosConnectError
  }
  throw new Error('connected')
}

describe('connecting to a local entry', () => {
  it('connects and reports region, address and the entry server identity', async () => {
    const entry = startEntry()
    const key = makeKey()
    const swqos = await connectTo(identityOf(key), { frankfurt: entry })

    const [connection, ...rest] = swqos.connections()
    expect(rest).toEqual([])
    expect(connection?.region).toBe('frankfurt')
    expect(connection?.address).toBe(entry.address())
    expect(connection?.serverIdentity).toBe(entry.serverIdentity())
    expect(connection?.open).toBe(true)
    expect(swqos.warnings()).toEqual([])
    expect(swqos.identity).toBe(key.address)
    expect(swqos.provider).toBe('erpc_swqos')
  })

  it('reaches the entry with the server name and ALPN of the Rust generated data', async () => {
    const expectedName = native().generatedServerName?.()
    const expectedAlpn = native().generatedAlpn?.()
    expect(expectedName).toBeTypeOf('string')
    expect(expectedAlpn?.length).toBeGreaterThan(0)
    // The entry speaks exactly the generated ALPN, so a client offering any
    // other protocol would be refused (see the ALPN mismatch test).
    const entry = startEntry({ alpn: expectedAlpn as Buffer })
    await connectTo(identityOf(makeKey()), { london: entry })

    await eventually(() => entry.serverNames().length === 1)
    expect(entry.serverNames()).toEqual([expectedName])
  })

  it('refuses an unregistered key as not_allowlisted, with the identity and the entry reason', async () => {
    const registered = makeKey()
    const unregistered = makeKey()
    const entry = startEntry({ allowlist: [registered.publicKey] })

    const error = await connectError(connectTo(identityOf(unregistered), { amsterdam: entry }))
    expect(error.kind).toBe('not_allowlisted')
    expect(error.stage).toBe('connect')
    expect(error.region).toBe('amsterdam')
    expect(error.identity).toBe(unregistered.address)
    expect(error.reason).toMatch(/whitelist/)
    expect(error.nextStep).toContain('Register')

    const swqos = await connectTo(identityOf(registered), { amsterdam: entry })
    expect(swqos.connections()).toHaveLength(1)
  })

  it('keeps the code and an escaped, cut reason for any other refusal', async () => {
    const entry = startEntry({
      rejectReason: `identity suspended\n\u001b[2K‮${'x'.repeat(400)}`,
    })
    const error = await connectError(connectTo(identityOf(makeKey()), { frankfurt: entry }))
    expect(error.kind).toBe('rejected')
    expect(error.code).toBe(0x100n + 40n)
    expect(error.reason).toContain('identity suspended')
    expect(error.reason).toMatch(/^[ -~]*$/)
    expect(error.reason).toContain('\\n\\u{1b}[2K\\u{202e}')
    expect(error.reason?.endsWith('x...')).toBe(true)
    expect(error.reason).toHaveLength(256 + '...'.length)
  })

  it('reports an entry that speaks another protocol as alpn_mismatch', async () => {
    const entry = startEntry({ alpn: Buffer.from('another-protocol') })
    const error = await connectError(connectTo(identityOf(makeKey()), { london: entry }))
    expect(error.kind).toBe('alpn_mismatch')
    expect(error.region).toBe('london')
  })

  it('keeps the fastest regions for nearest and turns a failed one into a warning', async () => {
    const fast = startEntry()
    const slow = startEntry({ verifyDelayMs: 300 })
    const refusing = startEntry({ rejectReason: 'closed for maintenance' })
    const swqos = await connectTo(
      identityOf(makeKey()),
      { frankfurt: slow, london: fast, amsterdam: refusing },
      { nearest: 2 },
    )

    expect(swqos.connections().map((connection) => connection.region)).toEqual([
      'london',
      'frankfurt',
    ])
    const warnings = swqos.warnings()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.kind).toBe('region_unavailable')
    expect(warnings[0]?.region).toBe('amsterdam')
    expect(warnings[0]?.reason).toContain('closed for maintenance')
  })

  it('refuses a connection beyond the per-minute budget with retryAfterMs', async () => {
    const entry = startEntry()
    const identity = identityOf(makeKey())
    for (let index = 0; index < SWQOS_CONNECTIONS_PER_MINUTE; index += 1) {
      const swqos = await connectTo(identity, { tokyo: entry })
      await swqos.close()
    }
    const error = await connectError(connectTo(identity, { tokyo: entry }))
    expect(error.kind).toBe('connect_budget_exhausted')
    expect(error.retryAfterMs).toBeGreaterThan(0)
    expect(error.retryAfterMs).toBeLessThanOrEqual(60_000)
  })

  it('close closes the connection from the client side', async () => {
    const entry = startEntry()
    const swqos = await connectTo(identityOf(makeKey()), { ny: entry })
    await eventually(() => entry.connections() === 1)
    expect(entry.closed()).toBe(0)

    await swqos.close()
    await eventually(() => entry.closed() === 1)
    expect(swqos.connections()).toEqual([])

    const second = await connectTo(identityOf(makeKey()), { ny: entry })
    await eventually(() => entry.connections() === 2)
    await second[Symbol.asyncDispose]()
    await eventually(() => entry.closed() === 2)
  })
})

describe('sending to a local entry', () => {
  it('writes the same bytes to one stream', async () => {
    const entry = startEntry()
    const swqos = await connectTo(identityOf(makeKey()), { tokyo: entry })
    const bytes = vector('v1_above_legacy_limit')
    const expected = vectors.find((candidate) => candidate.name === 'v1_above_legacy_limit')

    const receipt = await swqos.send(bytes)
    expect(receipt.region).toBe('tokyo')
    expect(receipt.size).toBe(bytes.length)
    expect(receipt.signature).toBe(
      expected !== undefined && 'ok' in expected.expected
        ? expected.expected.ok.firstSignature
        : undefined,
    )
    expect(receipt.transaction.format).toBe('v1')
    expect(receipt.handedOffAt.getTime()).toBeGreaterThan(Date.now() - 60_000)

    await eventually(() => entry.streams().length === 1)
    expect(entry.streams()).toEqual([bytes])
  })

  it('refuses a transaction that fails the check before opening a stream', async () => {
    const entry = startEntry()
    const swqos = await connectTo(identityOf(makeKey()), { singapore: entry })
    await eventually(() => entry.connections() === 1)

    const rejection = await swqos.send(vector('legacy_empty_signature')).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(rejection).toBeInstanceOf(SwqosCheckError)
    expect((rejection as SwqosCheckError).kind).toBe('empty_signature')
    await delay(100)
    expect(entry.streams()).toEqual([])
  })

  it('acknowledged resolves on receipt and rejects with connection_lost once the connection drops', async () => {
    const reading = startEntry()
    const swqos = await connectTo(identityOf(makeKey()), { ny: reading })
    const receipt = await swqos.send(vector('legacy_valid'))
    await receipt.acknowledged()

    const deaf = startEntry()
    const second = await connectTo(identityOf(makeKey()), { ny: deaf })
    await eventually(() => deaf.connections() === 1)
    deaf.dropIncomingDatagrams()
    const unacknowledged = await second.send(vector('legacy_valid'))
    const outcome = unacknowledged.acknowledged().then(
      () => 'acknowledged' as const,
      (error: unknown) => error,
    )
    expect(await Promise.race([outcome, delay(200).then(() => 'pending' as const)])).toBe('pending')

    deaf.closeAllConnections()
    const error = await outcome
    expect(error).toBeInstanceOf(SwqosSendError)
    expect((error as SwqosSendError).kind).toBe('connection_lost')
    expect((error as SwqosSendError).handedOff).toBe(true)
    expect(deaf.streams()).toEqual([])
  })
})
