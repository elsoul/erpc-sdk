// Addresses, base58, unsigned 64-bit integers, and the addresses that a Solana
// program derives.

import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'

import { concatBytes, hexToBytes } from './encoding'
import {
  BASE58_ALPHABET,
  ETHEREUM_CHAIN_ID,
  EVM_ADDRESS,
  SOLANA_ASSOCIATED_TOKEN_PROGRAM,
  SOLANA_TOKEN_PROGRAM,
  UINT64,
  UINT64_MAX,
} from './types'

export const normalizeEvmAddress = (value: unknown): string => {
  if (typeof value !== 'string' || !EVM_ADDRESS.test(value) || /^0x0{40}$/iu.test(value)) throw new Error('EVM address')
  return value.toLowerCase()
}

export const base58Decode = (value: unknown): Uint8Array => {
  if (typeof value !== 'string' || value.length === 0) throw new Error('base58')
  let result = 0n
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character)
    if (digit < 0) throw new Error('base58')
    result = result * 58n + BigInt(digit)
  }
  const bytes: number[] = []
  while (result > 0n) {
    bytes.push(Number(result & 0xffn))
    result >>= 8n
  }
  bytes.reverse()
  let leading = 0
  while (leading < value.length && value[leading] === '1') leading += 1
  return Uint8Array.from([...new Uint8Array(leading), ...bytes])
}

export const base58Encode = (value: Uint8Array): string => {
  let number = 0n
  for (const byte of value) number = number * 256n + BigInt(byte)
  let result = ''
  while (number > 0n) {
    const digit = Number(number % 58n)
    result = BASE58_ALPHABET[digit] + result
    number /= 58n
  }
  let leading = 0
  while (leading < value.length && value[leading] === 0) leading += 1
  return `${'1'.repeat(leading)}${result}`
}

export const canonicalSolanaAddress = (value: unknown): string => {
  const bytes = base58Decode(value)
  if (bytes.length !== 32 || base58Encode(bytes) !== value) throw new Error('Solana address')
  return value as string
}

export const uint64 = (value: unknown, positive = false): bigint => {
  if (typeof value !== 'string' || !UINT64.test(value) || value.length > 20) throw new Error('uint64')
  const parsed = BigInt(value)
  if (parsed > UINT64_MAX || (positive && parsed === 0n)) throw new Error('uint64')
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
