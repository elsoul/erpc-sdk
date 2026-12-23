// Bytes, hex, JSON and ABI words.

import { sha256 } from '@noble/hashes/sha2.js'
import { keccak_256 } from '@noble/hashes/sha3.js'

import { MAX_JSON_DEPTH, MAX_RESPONSE_BYTES } from './types'

export const concatBytes = (...parts: readonly Uint8Array[]): Uint8Array => {
  const length = parts.reduce((sum, part) => sum + part.length, 0)
  const result = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

export const bytesToHex = (bytes: Uint8Array): string =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')

export const hexToBytes = (value: string): Uint8Array => {
  const normalized = value.startsWith('0x') ? value.slice(2) : value
  if (!/^(?:[0-9a-fA-F]{2})*$/u.test(normalized)) throw new Error('invalid hex')
  const bytes = new Uint8Array(normalized.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(normalized.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

export const sha256Hex = (value: Uint8Array | string): string =>
  bytesToHex(sha256(typeof value === 'string' ? new TextEncoder().encode(value) : value))

export const keccakHex = (value: Uint8Array): string => bytesToHex(keccak_256(value))

export const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const assertJsonDepth = (value: unknown, depth = 0): void => {
  if (depth > MAX_JSON_DEPTH) throw new Error('json depth')
  if (Array.isArray(value)) {
    for (const child of value) assertJsonDepth(child, depth + 1)
  } else if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) assertJsonDepth(child, depth + 1)
  }
}

export const parseJsonObject = (text: string): Record<string, unknown> => {
  if (new TextEncoder().encode(text).length > MAX_RESPONSE_BYTES) throw new Error('response too large')
  const value = JSON.parse(text) as unknown
  assertJsonDepth(value)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('object expected')
  return value as Record<string, unknown>
}

export const wordUint = (value: bigint): Uint8Array => {
  if (value < 0n || value >= (1n << 256n)) throw new Error('ABI uint')
  const result = new Uint8Array(32)
  let remaining = value
  for (let index = 31; index >= 0; index -= 1) {
    result[index] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return result
}

export const wordBytes32 = (value: Uint8Array): Uint8Array => {
  if (value.length !== 32) throw new Error('bytes32')
  return value
}

const pad32 = (value: Uint8Array): Uint8Array => {
  const padded = new Uint8Array(Math.ceil(value.length / 32) * 32)
  padded.set(value)
  return padded
}

export const encodeAbiBytes = (value: Uint8Array): Uint8Array =>
  concatBytes(wordUint(BigInt(value.length)), pad32(value))

export const encodeAbiWithDynamics = (
  head: readonly Uint8Array[],
  dynamics: readonly Uint8Array[],
): Uint8Array => {
  const headSize = (head.length + dynamics.length) * 32
  let offset = headSize
  const offsets = dynamics.map((value) => {
    const current = offset
    offset += 32 + Math.ceil(value.length / 32) * 32
    return current
  })
  return concatBytes(
    ...head.map((word) => word),
    ...offsets.map((entry) => wordUint(BigInt(entry))),
    ...dynamics.map(encodeAbiBytes),
  )
}
