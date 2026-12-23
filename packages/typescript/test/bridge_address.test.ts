import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { describe, expect, it } from 'vitest'
import { isOnCurveZip215 } from '../src/bridge_local/address'

const byLibrary = (bytes: Uint8Array): boolean => {
  try {
    ed25519.Point.fromBytes(bytes, true)
    return true
  } catch {
    return false
  }
}

const littleEndian = (value: bigint): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, index) => Number((value >> BigInt(8 * index)) & 0xffn))

describe('the Ed25519 check of a derived address', () => {
  it('answers as the library does', () => {
    const prime = 2n ** 255n - 19n
    const small = Array.from({ length: 20 }, (_, index) => BigInt(index))
    const edges = [...small, ...small.map((value) => prime - 10n + value), 2n ** 255n - 1n]
      .flatMap((y) => [littleEndian(y), littleEndian(y + 2n ** 255n)])
    const hashes = Array.from({ length: 200 }, (_, index) => sha256(Uint8Array.of(index)))
    const answers = [...edges, ...hashes].map((bytes) => {
      expect(isOnCurveZip215(bytes), bytes.join()).toBe(byLibrary(bytes))
      return byLibrary(bytes)
    })
    // About half of all values are on the curve, so both answers were compared.
    expect(answers.filter(Boolean).length).toBeGreaterThan(80)
    expect(answers.filter((answer) => !answer).length).toBeGreaterThan(80)
  })

  it('refuses bytes of another length', () => {
    for (const length of [0, 31, 33]) expect(isOnCurveZip215(new Uint8Array(length))).toBe(false)
  })
})
