// Reads the JSON of a Bitcoin node within fixed limits, and keeps each number as text.

import { parse } from 'lossless-json'

import { ErpcInvalidResponseError } from '../errors'

export const BITCOIN_RESPONSE_LIMITS = /* @__PURE__ */ Object.freeze({
  maxBodyBytes: 67_108_864,
  maxDepth: 64,
  maxTokens: 1_000_000,
  maxLexemeBytes: 1_024,
  maxCoefficientDigits: 1_000,
  minExponent10: -10_000,
  maxExponent10: 10_000,
})

const NUMBER_PATTERN = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/u

export interface BitcoinNumberTuple {
  readonly sign: -1 | 0 | 1
  readonly coefficient: string
  readonly exponent10: string
}

export class BitcoinJsonNumber {
  readonly value: string

  constructor(value: string) {
    canonicalizeBitcoinNumber(value)
    this.value = value
    Object.freeze(this)
  }

  toString(): string {
    return this.value
  }
}

export type BitcoinJsonPrimitive =
  | boolean
  | null
  | string
  | BitcoinJsonNumber

export type BitcoinJsonValue =
  | BitcoinJsonPrimitive
  | readonly BitcoinJsonValue[]
  | { readonly [key: string]: BitcoinJsonValue }

type BitcoinJsonObject = { [key: string]: BitcoinJsonValue }

export const invalidResponse = (): ErpcInvalidResponseError =>
  new ErpcInvalidResponseError()

const isDigit = (value: string | undefined): boolean =>
  value !== undefined && value >= '0' && value <= '9'

const checkedExponent = (value: string): number => {
  const sign = value.startsWith('-') ? -1 : 1
  const digits = value[0] === '-' || value[0] === '+' ? value.slice(1) : value
  const normalized = digits.replace(/^0+/u, '') || '0'
  if (normalized.length > 5 || Number(normalized) > 10_000) {
    throw invalidResponse()
  }
  return sign * Number(normalized)
}

export const canonicalizeBitcoinNumber = (
  value: string,
): BitcoinNumberTuple => {
  if (value.length > BITCOIN_RESPONSE_LIMITS.maxLexemeBytes) {
    throw invalidResponse()
  }
  const match = NUMBER_PATTERN.exec(value)
  if (match === null) throw invalidResponse()

  const signToken = match[1] ?? ''
  const integer = match[2] ?? ''
  const fraction = match[3] ?? ''
  const exponent = checkedExponent(match[4] ?? '0')
  const rawCoefficient = integer + fraction
  if (rawCoefficient.length > BITCOIN_RESPONSE_LIMITS.maxCoefficientDigits) {
    throw invalidResponse()
  }

  const withoutLeadingZeroes = rawCoefficient.replace(/^0+/u, '') || '0'
  if (withoutLeadingZeroes === '0') {
    return { sign: 0, coefficient: '0', exponent10: '0' }
  }

  const coefficient = withoutLeadingZeroes.replace(/0+$/u, '')
  const trailingZeroes = withoutLeadingZeroes.length - coefficient.length
  const exponent10 = exponent - fraction.length + trailingZeroes
  if (
    exponent10 < BITCOIN_RESPONSE_LIMITS.minExponent10 ||
    exponent10 > BITCOIN_RESPONSE_LIMITS.maxExponent10
  ) {
    throw invalidResponse()
  }

  return {
    sign: signToken === '-' ? -1 : 1,
    coefficient,
    exponent10: String(exponent10),
  }
}

export const bitcoinNumberTuple = (
  value: BitcoinJsonNumber,
): BitcoinNumberTuple => canonicalizeBitcoinNumber(value.value)

const scanNumber = (
  text: string,
  start: number,
): { readonly end: number; readonly lexeme: string } => {
  let index = start
  if (text[index] === '-') index += 1

  if (text[index] === '0') {
    index += 1
  } else if (isDigit(text[index]) && text[index] !== '0') {
    index += 1
    while (isDigit(text[index])) index += 1
  } else {
    throw invalidResponse()
  }

  if (text[index] === '.') {
    index += 1
    if (!isDigit(text[index])) throw invalidResponse()
    while (isDigit(text[index])) index += 1
  }

  if (text[index] === 'e' || text[index] === 'E') {
    index += 1
    if (text[index] === '+' || text[index] === '-') index += 1
    if (!isDigit(text[index])) throw invalidResponse()
    while (isDigit(text[index])) index += 1
  }

  const lexeme = text.slice(start, index)
  canonicalizeBitcoinNumber(lexeme)
  return { end: index, lexeme }
}

const skipString = (text: string, start: number): number => {
  let index = start + 1
  while (index < text.length) {
    const character = text[index]
    if (character === '\\') {
      index += 2
      continue
    }
    if (character === '"') return index + 1
    index += 1
  }
  throw invalidResponse()
}

const isWhitespace = (value: string | undefined): boolean =>
  value === ' ' || value === '\n' || value === '\r' || value === '\t'

const scanLiteral = (text: string, start: number, literal: string): number => {
  if (text.slice(start, start + literal.length) !== literal) {
    throw invalidResponse()
  }
  return start + literal.length
}

/**
 * Runs the bounded, non-recursive resource and number preflight. The native
 * parser remains responsible for JSON syntax and object construction.
 */
export const preflightBitcoinJson = (text: string): void => {
  let index = 0
  let depth = 0
  let tokens = 0

  const addToken = (): void => {
    tokens += 1
    if (tokens > BITCOIN_RESPONSE_LIMITS.maxTokens) throw invalidResponse()
  }

  while (index < text.length) {
    const character = text[index]
    if (isWhitespace(character) || character === ',' || character === ':') {
      index += 1
      continue
    }

    if (character === '"') {
      addToken()
      index = skipString(text, index)
      continue
    }

    if (character === '{' || character === '[') {
      addToken()
      depth += 1
      if (depth > BITCOIN_RESPONSE_LIMITS.maxDepth) throw invalidResponse()
      index += 1
      continue
    }

    if (character === '}' || character === ']') {
      if (depth === 0) throw invalidResponse()
      depth -= 1
      index += 1
      continue
    }

    if (character === '-' || isDigit(character)) {
      const number = scanNumber(text, index)
      addToken()
      index = number.end
      continue
    }

    if (character === 't') {
      index = scanLiteral(text, index, 'true')
      addToken()
      continue
    }
    if (character === 'f') {
      index = scanLiteral(text, index, 'false')
      addToken()
      continue
    }
    if (character === 'n') {
      index = scanLiteral(text, index, 'null')
      addToken()
      continue
    }

    // Leave punctuation and any other malformed character for the native
    // parser. This preflight must not become a second JSON implementation.
    index += 1
  }

  if (depth !== 0) throw invalidResponse()
}

export const isBitcoinJsonObject = (value: unknown): value is BitcoinJsonObject =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof BitcoinJsonNumber)

const isBitcoinJsonValue = (value: unknown, depth = 0): value is BitcoinJsonValue => {
  if (value instanceof BitcoinJsonNumber) return true
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return true
  }
  if (depth > BITCOIN_RESPONSE_LIMITS.maxDepth) return false
  if (Array.isArray(value)) return value.every((item) => isBitcoinJsonValue(item, depth + 1))
  if (!isBitcoinJsonObject(value)) return false
  return Object.values(value).every((item) => isBitcoinJsonValue(item, depth + 1))
}

export const decodeBitcoinJson = (text: string): BitcoinJsonValue => {
  preflightBitcoinJson(text)
  try {
    const value = parse(text, undefined, {
      onDuplicateKey: ({ newValue }) => newValue,
      parseNumber: (raw) => new BitcoinJsonNumber(raw),
    })
    if (!isBitcoinJsonValue(value)) throw invalidResponse()
    return value
  } catch (error) {
    if (error instanceof ErpcInvalidResponseError) throw error
    throw invalidResponse()
  }
}
