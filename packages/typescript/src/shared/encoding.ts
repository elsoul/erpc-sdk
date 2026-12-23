// EVM addresses, unsigned 64-bit integers, base58 and base64.

export const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/u
/** Whole bytes in hex. `0x` alone is no bytes. */
export const HEX_BYTES = /^0x(?:[0-9a-fA-F]{2})*$/u
export const UINT64_MAX = 18_446_744_073_709_551_615n
const ZERO_EVM_ADDRESS = '0x0000000000000000000000000000000000000000'
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** An EVM address in lower case, or undefined when `value` is not one. */
export const parseEvmAddress = (value: unknown): string | undefined =>
  typeof value === 'string' && EVM_ADDRESS.test(value) ? value.toLowerCase() : undefined

/** An EVM address in lower case, or undefined when `value` is not one or is all zeros. */
export const parseNonzeroEvmAddress = (value: unknown): string | undefined => {
  const address = parseEvmAddress(value)
  return address === ZERO_EVM_ADDRESS ? undefined : address
}

/** The integer that `value` writes in decimal, or undefined when it is not a uint64. */
export const parseUint64 = (value: unknown): bigint | undefined => {
  if (typeof value !== 'string' || value.length > 20 || !/^(0|[1-9][0-9]*)$/u.test(value)) return undefined
  const parsed = BigInt(value)
  return parsed > UINT64_MAX ? undefined : parsed
}

/** Throws when `value` is empty or is not base58. */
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

/** The bytes of base64 text, or undefined unless `text` is what `base64Encode` gives for them. */
export const base64Decode = (text: string): Uint8Array | undefined => {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(text)) return undefined
  const binary = atob(text)
  if (btoa(binary) !== text) return undefined
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

export const base64Encode = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
