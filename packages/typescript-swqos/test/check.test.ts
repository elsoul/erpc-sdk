import { describe, expect, it } from 'vitest'
import {
  SwqosCheckError,
  certificatePublicKey,
  checkTransaction,
  clientCertificateDer,
} from '../src/index.js'
import { certificateVectors, vectors } from './support.js'

describe('the pre-send check and the client certificate', () => {
  it('checkTransaction matches every shared vector', () => {
    const mismatches: string[] = []
    for (const vector of vectors) {
      const bytes = Buffer.from(vector.hex, 'hex')
      if ('ok' in vector.expected) {
        const want = vector.expected.ok
        const got = checkTransaction(bytes)
        const expected = {
          format: want.format,
          size: want.size,
          signatureCount: want.signatureCount,
          signature: want.firstSignature,
          recentBlockhash: want.recentBlockhash,
          usesDurableNonce: want.usesDurableNonce,
        }
        if (JSON.stringify(got) !== JSON.stringify(expected)) {
          mismatches.push(`${vector.name}: ${JSON.stringify(got)}`)
        }
      } else {
        const want = vector.expected.error
        try {
          checkTransaction(bytes)
          mismatches.push(`${vector.name}: accepted`)
        } catch (error) {
          if (!(error instanceof SwqosCheckError) || error.kind !== want.kind) {
            mismatches.push(`${vector.name}: ${String(error)}`)
          }
        }
      }
    }
    expect(vectors.length).toBeGreaterThan(0)
    expect(mismatches).toEqual([])
  })

  it('clientCertificateDer matches every shared certificate vector', () => {
    expect(certificateVectors.length).toBeGreaterThan(0)
    for (const vector of certificateVectors) {
      const publicKey = Buffer.from(vector.publicKeyHex, 'hex')
      const certificate = Buffer.from(clientCertificateDer(publicKey))
      expect(certificate.toString('hex'), vector.name).toBe(vector.certificateDerHex)
      expect(Buffer.from(certificatePublicKey(certificate) ?? []), vector.name).toEqual(publicKey)
    }
    expect(() => clientCertificateDer(new Uint8Array(31))).toThrow(TypeError)
  })
})
