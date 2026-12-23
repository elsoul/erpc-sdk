// Decodes base58 and base64, and checks the shape of a Solana transaction.

import { base58Decode, base58Encode, base64Decode } from '../shared/encoding'
import { fail, type BridgeErrorCode } from './errors'
import { requireString } from './request'

export const decodeBase58 = (
  value: unknown,
  expectedBytes: number,
  code: BridgeErrorCode,
): Uint8Array => {
  const text = requireString(value, code)
  if (text.length > expectedBytes * 2) fail(code)
  let bytes: Uint8Array
  try {
    bytes = base58Decode(text)
  } catch {
    return fail(code)
  }
  if (bytes.length !== expectedBytes || base58Encode(bytes) !== text) fail(code)
  return bytes
}

const decodeBase64 = (value: unknown, code: BridgeErrorCode): Uint8Array =>
  base64Decode(requireString(value, code)) ?? fail(code)

interface ByteCursor {
  readonly bytes: Uint8Array
  index: number
}

const readBytes = (cursor: ByteCursor, count: number, code: BridgeErrorCode): Uint8Array => {
  if (!Number.isSafeInteger(count) || count < 0 || cursor.index + count > cursor.bytes.length) fail(code)
  const value = cursor.bytes.slice(cursor.index, cursor.index + count)
  cursor.index += count
  return value
}

const readShortVec = (cursor: ByteCursor, maximum: number, code: BridgeErrorCode): number => {
  let value = 0
  let shift = 0
  for (let count = 0; count < 5; count += 1) {
    const byte = readBytes(cursor, 1, code)[0] ?? 0
    const payload = byte & 0x7f
    if (shift >= 28 || payload > Math.floor(Number.MAX_SAFE_INTEGER / 2 ** shift)) fail(code)
    value += payload * 2 ** shift
    if ((byte & 0x80) === 0) {
      if (count > 0 && payload === 0) fail(code)
      if (!Number.isSafeInteger(value) || value > maximum) fail(code)
      return value
    }
    shift += 7
  }
  return fail(code)
}

const allZero = (bytes: Uint8Array): boolean => bytes.every((byte) => byte === 0)

export const validateSolanaTransaction = (
  encoded: unknown,
  feePayer: string,
): string => {
  const bytes = decodeBase64(encoded, 'BRIDGE_BUILD_INVALID')
  if (bytes.byteLength === 0 || bytes.byteLength > 1232) fail('BRIDGE_BUILD_INVALID')
  const cursor: ByteCursor = { bytes, index: 0 }
  const signatureCount = readShortVec(cursor, 1, 'BRIDGE_BUILD_INVALID')
  if (signatureCount !== 1 || !allZero(readBytes(cursor, 64, 'BRIDGE_BUILD_INVALID'))) {
    fail('BRIDGE_BUILD_INVALID')
  }
  const version = readBytes(cursor, 1, 'BRIDGE_BUILD_INVALID')[0]
  if (version !== 0x80) fail('BRIDGE_BUILD_INVALID')
  const requiredSignatures = readBytes(cursor, 1, 'BRIDGE_BUILD_INVALID')[0] ?? 0
  const readonlySigned = readBytes(cursor, 1, 'BRIDGE_BUILD_INVALID')[0] ?? 0
  const readonlyUnsigned = readBytes(cursor, 1, 'BRIDGE_BUILD_INVALID')[0] ?? 0
  if (requiredSignatures !== 1 || readonlySigned !== 0) fail('BRIDGE_BUILD_INVALID')
  const staticKeyCount = readShortVec(cursor, 64, 'BRIDGE_BUILD_INVALID')
  if (staticKeyCount === 0 || readonlyUnsigned >= staticKeyCount) fail('BRIDGE_BUILD_INVALID')
  const staticKeys = readBytes(cursor, staticKeyCount * 32, 'BRIDGE_BUILD_INVALID')
  const payerBytes = decodeBase58(feePayer, 32, 'BRIDGE_BUILD_INVALID')
  if (!staticKeys.slice(0, 32).every((byte, index) => byte === payerBytes[index])) fail('BRIDGE_BUILD_INVALID')
  readBytes(cursor, 32, 'BRIDGE_BUILD_INVALID')
  const instructionCount = readShortVec(cursor, 64, 'BRIDGE_BUILD_INVALID')
  let largestAccountIndex = -1
  for (let instruction = 0; instruction < instructionCount; instruction += 1) {
    largestAccountIndex = Math.max(
      largestAccountIndex,
      readBytes(cursor, 1, 'BRIDGE_BUILD_INVALID')[0] ?? 0,
    )
    const accountCount = readShortVec(cursor, 64, 'BRIDGE_BUILD_INVALID')
    const accountIndices = readBytes(cursor, accountCount, 'BRIDGE_BUILD_INVALID')
    for (const index of accountIndices) largestAccountIndex = Math.max(largestAccountIndex, index)
    const dataLength = readShortVec(cursor, 1024, 'BRIDGE_BUILD_INVALID')
    readBytes(cursor, dataLength, 'BRIDGE_BUILD_INVALID')
  }
  const lookupCount = readShortVec(cursor, 32, 'BRIDGE_BUILD_INVALID')
  let loadedAddressCount = 0
  for (let lookup = 0; lookup < lookupCount; lookup += 1) {
    readBytes(cursor, 32, 'BRIDGE_BUILD_INVALID')
    const writableCount = readShortVec(cursor, 64, 'BRIDGE_BUILD_INVALID')
    readBytes(cursor, writableCount, 'BRIDGE_BUILD_INVALID')
    const readonlyCount = readShortVec(cursor, 64, 'BRIDGE_BUILD_INVALID')
    readBytes(cursor, readonlyCount, 'BRIDGE_BUILD_INVALID')
    loadedAddressCount += writableCount + readonlyCount
    if (loadedAddressCount > 256) fail('BRIDGE_BUILD_INVALID')
  }
  if (largestAccountIndex >= staticKeyCount + loadedAddressCount || cursor.index !== bytes.length) {
    fail('BRIDGE_BUILD_INVALID')
  }
  return requireString(encoded, 'BRIDGE_BUILD_INVALID')
}
