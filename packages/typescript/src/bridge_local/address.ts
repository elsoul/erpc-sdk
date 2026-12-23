// Addresses, unsigned 64-bit integers, and the addresses that a Solana program
// derives.

import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'

import { ETHEREUM_CHAIN_ID } from '../bridge/request'
import {
  base58Decode,
  base58Encode,
  parseNonzeroEvmAddress,
  parseUint64,
} from '../shared/encoding'
import { concatBytes, hexToBytes } from './encoding'
import { SOLANA_ASSOCIATED_TOKEN_PROGRAM, SOLANA_TOKEN_PROGRAM } from './types'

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

export const isOnCurveZip215 = (bytes: Uint8Array): boolean => {
  try {
    ed25519.Point.fromBytes(bytes, true)
    return true
  } catch {
    return false
  }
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
