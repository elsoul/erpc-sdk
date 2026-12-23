// Addresses, unsigned 64-bit integers, and the addresses that a Solana program
// derives.

import { sha256 } from '@noble/hashes/sha2.js'

import { ETHEREUM_CHAIN_ID } from '../bridge/request'
import {
  base58Decode,
  base58Encode,
  parseNonzeroEvmAddress,
  parseUint64,
} from '../shared/encoding'
import { bytesToHex, concatBytes, hexToBytes } from './encoding'
import { SOLANA_ASSOCIATED_TOKEN_PROGRAM, SOLANA_TOKEN_PROGRAM } from './types'

// The prime 2^255 - 19 and the constant d of Ed25519 (RFC 8032, section 5.1).
const ED25519_P = 0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffedn
const ED25519_D = 0x52036cee2b6ffe738cc740797779e89800700a4d4141d8ab75eb4dca135978a3n

export const normalizeEvmAddress = (value: unknown): string => {
  const address = parseNonzeroEvmAddress(value)
  if (address === undefined) throw new Error('EVM address')
  return address
}

export const canonicalSolanaAddress = (value: unknown): string => {
  const bytes = base58Decode(value)
  if (bytes.length !== 32 || base58Encode(bytes) !== value) throw new Error('Solana address')
  return value as string
}

export const uint64 = (value: unknown, positive = false): bigint => {
  const parsed = parseUint64(value)
  if (parsed === undefined || (positive && parsed === 0n)) throw new Error('uint64')
  return parsed
}

export const wordAddress = (value: string): Uint8Array => {
  const bytes = hexToBytes(normalizeEvmAddress(value))
  return concatBytes(new Uint8Array(12), bytes)
}

export const nativeAddressBytes = (value: string, chainId: string): Uint8Array => {
  if (chainId === ETHEREUM_CHAIN_ID) return wordAddress(value)
  canonicalSolanaAddress(value)
  return base58Decode(value)
}

/**
 * The Jacobi symbol of `a` over an odd `n`. For a prime `n` it is -1 exactly when `a`
 * has no square root.
 */
const jacobi = (a: bigint, n: bigint): number => {
  let [top, bottom, symbol] = [a % n, n, 1]
  while (top !== 0n) {
    while ((top & 1n) === 0n) {
      top >>= 1n
      if ((bottom & 7n) === 3n || (bottom & 7n) === 5n) symbol = -symbol
    }
    if ((top & 3n) === 3n && (bottom & 3n) === 3n) symbol = -symbol
    ;[top, bottom] = [bottom % top, top]
  }
  return bottom === 1n ? symbol : 0
}

/**
 * Whether 32 bytes are a point of Ed25519, by the rules of ZIP 215: a derived address
 * is not one. The bytes are public, so this need not take the same time for all of them.
 */
export const isOnCurveZip215 = (bytes: Uint8Array): boolean => {
  if (bytes.length !== 32) return false
  // The bytes are little-endian. The top bit is the sign of x, and the rest is y.
  const y = BigInt.asUintN(255, BigInt(`0x${bytesToHex(bytes.slice().reverse())}`))
  // The curve is x² = (y² - 1) / (d·y² + 1). The divisor is never 0, and a quotient
  // has a square root exactly when the product has one.
  const y2 = (y * y) % ED25519_P
  return jacobi((y2 + ED25519_P - 1n) * (ED25519_D * y2 + 1n), ED25519_P) !== -1
}

export const findProgramAddress = (
  seeds: readonly Uint8Array[],
  programId: string,
): { readonly address: string; readonly bump: number } => {
  if (seeds.length > 16 || seeds.some((seed) => seed.length > 32)) throw new Error('PDA seeds')
  const program = base58Decode(programId)
  if (program.length !== 32) throw new Error('PDA program')
  const suffix = new TextEncoder().encode('ProgramDerivedAddress')
  for (let bump = 255; bump >= 0; bump -= 1) {
    const candidate = sha256(concatBytes(...seeds, Uint8Array.from([bump]), program, suffix))
    if (!isOnCurveZip215(candidate)) return { address: base58Encode(candidate), bump }
  }
  throw new Error('PDA unavailable')
}

export const associatedTokenAddress = (
  owner: string,
  mint: string,
  allowOwnerOffCurve: boolean,
): string => {
  const ownerBytes = base58Decode(owner)
  const mintBytes = base58Decode(mint)
  if (ownerBytes.length !== 32 || mintBytes.length !== 32) throw new Error('ATA address')
  if (!allowOwnerOffCurve && isOnCurveZip215(ownerBytes) === false) throw new Error('ATA owner')
  return findProgramAddress(
    [ownerBytes, base58Decode(SOLANA_TOKEN_PROGRAM), mintBytes],
    SOLANA_ASSOCIATED_TOKEN_PROGRAM,
  ).address
}
