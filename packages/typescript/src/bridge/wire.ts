// Decodes base58 and base64, and checks the shape of a Solana transaction.

import { fail, type BridgeErrorCode } from './errors'
import { BASE58_ALPHABET, BASE64, requireString } from './request'

const encodeBase58 = (bytes: Uint8Array): string => {
  let zeroes = 0
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes += 1
  if (zeroes === bytes.length) return '1'.repeat(zeroes)
  const digits: number[] = [0]
  for (const byte of bytes) {
    let carry = byte
    for (let index = 0; index < digits.length; index += 1) {
      const value = (digits[index] ?? 0) * 256 + carry
      digits[index] = value % 58
      carry = Math.floor(value / 58)
    }
    while (carry > 0) {
      digits.push(carry % 58)
      carry = Math.floor(carry / 58)
    }
  }
  let result = '1'.repeat(zeroes)
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    result += BASE58_ALPHABET[digits[index] ?? 0] ?? ''
  }
  return result === '' ? '1' : result
}

export const decodeBase58 = (
  value: unknown,
  expectedBytes: number,
  code: BridgeErrorCode,
): Uint8Array => {
  const text = requireString(value, code)
  if (text.length > expectedBytes * 2 || [...text].some((char) => !BASE58_ALPHABET.includes(char))) {
    fail(code)
  }
  const bytes: number[] = [0]
  for (const char of text) {
    const digit = BASE58_ALPHABET.indexOf(char)
    let carry = digit
    for (let index = 0; index < bytes.length; index += 1) {
      const current = (bytes[index] ?? 0) * 58 + carry
      bytes[index] = current % 256
      carry = Math.floor(current / 256)
    }
    while (carry > 0) {
      bytes.push(carry % 256)
      carry = Math.floor(carry / 256)
    }
  }
  let zeroes = 0
  while (zeroes < text.length && text[zeroes] === '1') zeroes += 1
  const result = new Uint8Array(zeroes + (bytes.length === 1 && bytes[0] === 0 ? 0 : bytes.length))
  for (let index = 0; index < bytes.length && !(bytes.length === 1 && bytes[0] === 0); index += 1) {
    result[result.length - 1 - index] = bytes[index] ?? 0
  }
  if (result.length !== expectedBytes || encodeBase58(result) !== text) fail(code)
  return result
}

const decodeBase64 = (value: unknown, code: BridgeErrorCode): Uint8Array => {
  const text = requireString(value, code)
  if (!BASE64.test(text)) fail(code)
  let binary: string
  try {
    binary = globalThis.atob(text)
  } catch {
    return fail(code)
  }
  const result = Uint8Array.from(binary, (character) => character.charCodeAt(0))
  let canonical: string
  try {
    canonical = globalThis.btoa(binary)
  } catch {
    return fail(code)
  }
  if (canonical !== text) fail(code)
  return result
}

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
