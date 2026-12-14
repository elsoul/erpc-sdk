import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { vi } from 'vitest'
import {
  Swqos,
  SwqosIdentity,
  type SwqosConnectOptions,
  type SwqosRegion,
} from '../src/index.js'
import { native } from '../src/native.js'
import type { NativeFakeEntry, NativeFakeEntryOptions, NativeModule } from '../src/native-types.js'

export { delay }

/** A fresh Ed25519 key, made when the test runs and never written to the repo. */
export interface TestKey {
  readonly seed: Buffer
  readonly publicKey: Buffer
  /** The 64-byte Solana layout: the seed, then the public key. */
  readonly keypair: Buffer
  /** The `solana-keygen` JSON text. */
  readonly json: string
  /** The public key in base58. */
  readonly address: string
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export function base58(bytes: Uint8Array): string {
  let value = 0n
  for (const byte of bytes) value = (value << 8n) | BigInt(byte)
  let out = ''
  while (value > 0n) {
    out = ALPHABET[Number(value % 58n)] + out
    value /= 58n
  }
  const zeros = bytes.findIndex((byte) => byte !== 0)
  return '1'.repeat(zeros === -1 ? bytes.length : zeros) + out
}

export function makeKey(): TestKey {
  const { privateKey } = generateKeyPairSync('ed25519')
  const jwk = privateKey.export({ format: 'jwk' })
  const seed = Buffer.from(jwk.d as string, 'base64url')
  const publicKey = Buffer.from(jwk.x as string, 'base64url')
  const keypair = Buffer.concat([seed, publicKey])
  return {
    seed,
    publicKey,
    keypair,
    json: `[${[...keypair].join(',')}]`,
    address: base58(publicKey),
  }
}

export function identityOf(key: TestKey): SwqosIdentity {
  return SwqosIdentity.fromKeypairBytes(key.keypair)
}

interface Vector {
  name: string
  hex: string
  expected:
    | {
        ok: {
          format: string
          size: number
          signatureCount: number
          firstSignature: string
          recentBlockhash: string
          usesDurableNonce: boolean
        }
      }
    | { error: { kind: string } }
}

export const vectors: Vector[] = JSON.parse(
  readFileSync(new URL('../../../registry/swqos-check-vectors.json', import.meta.url), 'utf8'),
).vectors

export function vector(name: string): Buffer {
  const found = vectors.find((candidate) => candidate.name === name)
  if (found === undefined) throw new Error(`no vector named ${name}`)
  return Buffer.from(found.hex, 'hex')
}

interface CertificateVector {
  name: string
  publicKeyHex: string
  certificateDerHex: string
  certificateDerSha256: string
}

export const certificateVectors: CertificateVector[] = JSON.parse(
  readFileSync(
    new URL('../../../registry/swqos-certificate-vectors.json', import.meta.url),
    'utf8',
  ),
).vectors

const entries: NativeFakeEntry[] = []
const clients: Swqos[] = []

function stand(): Required<Pick<NativeModule, 'fakeEntryStart'>> {
  const { fakeEntryStart } = native()
  if (fakeEntryStart === undefined) {
    throw new Error('the addon was not built with --features test-entry')
  }
  return { fakeEntryStart }
}

export function startEntry(options: NativeFakeEntryOptions = {}): NativeFakeEntry {
  const entry = stand().fakeEntryStart(options)
  entries.push(entry)
  return entry
}

/** Connects to stand-in entries, one per region. */
export async function connectTo(
  identity: SwqosIdentity,
  entriesByRegion: Readonly<Partial<Record<SwqosRegion, NativeFakeEntry>>>,
  options: Partial<SwqosConnectOptions> = {},
): Promise<Swqos> {
  const regions = Object.keys(entriesByRegion) as SwqosRegion[]
  const endpoints = Object.fromEntries(
    Object.entries(entriesByRegion).map(([region, entry]) => [region, entry.address()]),
  )
  const client = await Swqos.connect({
    identity,
    regions,
    endpoints,
    connectTimeoutMs: 3000,
    ...options,
  })
  clients.push(client)
  return client
}

export async function eventually(condition: () => boolean): Promise<void> {
  await vi.waitFor(
    () => {
      if (!condition()) throw new Error('not yet')
    },
    { timeout: 3000, interval: 5 },
  )
}

export async function stopEverything(): Promise<void> {
  for (const client of clients.splice(0)) await client.close()
  for (const entry of entries.splice(0)) entry.stop()
}
