import { errorFromFailure } from './errors.js'
import { native } from './native.js'
import type { NativeCheckedDetails } from './native-types.js'

/** What the pre-send check read from an accepted transaction. */
export interface CheckedTransaction {
  readonly format: 'legacy' | 'v0' | 'v1'
  readonly size: number
  readonly signatureCount: number
  /** The first signature (the transaction id) in base58. */
  readonly signature: string
  /** The recent blockhash in base58; the nonce value for a durable-nonce transaction. */
  readonly recentBlockhash: string
  readonly usesDurableNonce: boolean
}

export function checkedTransaction(details: NativeCheckedDetails): CheckedTransaction {
  return {
    format: details.format as CheckedTransaction['format'],
    size: details.size,
    signatureCount: details.signatureCount,
    signature: details.signature,
    recentBlockhash: details.recentBlockhash,
    usesDurableNonce: details.usesDurableNonce,
  }
}

/** Copies a `Uint8Array` into a `Buffer` the addon may keep. */
export function copyBytes(bytes: unknown, what: string): Buffer {
  if (!(bytes instanceof Uint8Array)) throw new TypeError(`${what} must be a Uint8Array`)
  return Buffer.from(bytes)
}

/**
 * The check `Swqos.send` runs before it opens a stream, on its own. Throws a
 * `SwqosCheckError` for a transaction the entries would drop.
 */
export function checkTransaction(bytes: Uint8Array): CheckedTransaction {
  const outcome = native().checkTransaction(copyBytes(bytes, 'the transaction'))
  if (!outcome.ok) throw errorFromFailure(outcome)
  return checkedTransaction(outcome.transaction)
}

/**
 * The client certificate DER the SDK presents for a 32-byte Ed25519 public key
 * (exposed so the layout can be compared with other Solana QUIC clients).
 */
export function clientCertificateDer(publicKey: Uint8Array): Uint8Array {
  const certificate = native().clientCertificateDer(copyBytes(publicKey, 'the public key'))
  if (certificate === null || certificate === undefined) {
    throw new TypeError('the public key must be 32 bytes')
  }
  return certificate
}

/** The Ed25519 public key in a certificate's SubjectPublicKeyInfo, if readable. */
export function certificatePublicKey(certificate: Uint8Array): Uint8Array | undefined {
  return native().certificatePublicKey(copyBytes(certificate, 'the certificate')) ?? undefined
}
