import { parse } from 'lossless-json'
import { ErpcInvalidResponseError } from '../errors'

/** A JSON number kept as the digits the server sent. */
export interface ExactNumber {
  readonly value: string
}

export interface ExactJson {
  readonly encode: (value: unknown) => string
  readonly parse: (text: string) => unknown
}

const parseWith = (text: string, parseNumber: (raw: string) => unknown): unknown => {
  try {
    return parse(text, undefined, {
      onDuplicateKey: ({ newValue }) => newValue,
      parseNumber,
    })
  } catch {
    throw new ErpcInvalidResponseError('ERPC returned malformed JSON')
  }
}

/** Reads JSON as `JSON.parse` does, with a `bigint` for an integer it would round. */
export const parseExactIntegers = (text: string): unknown => parseWith(text, (raw) => {
  const value = Number(raw)
  return Number.isSafeInteger(value) || !/^-?\d+$/u.test(raw) ? value : BigInt(raw)
})

/** Reads and writes JSON of one chain without rounding an integer. */
export const createExactJson = (
  NumberType: new (value: string) => ExactNumber,
  chain: string,
  integerFits: (value: bigint) => boolean = () => true,
): ExactJson => {
  const encode = (value: unknown, seen: WeakSet<object>): string => {
    if (value instanceof NumberType) return value.value
    if (typeof value === 'bigint') {
      if (!integerFits(value)) throw new ErpcInvalidResponseError(`Invalid ${chain} integer`)
      return value.toString()
    }
    if (value === null) return 'null'
    if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new ErpcInvalidResponseError(`Invalid ${chain} number`)
      return JSON.stringify(value)
    }
    if (typeof value !== 'object' || seen.has(value)) {
      throw new ErpcInvalidResponseError(`Invalid ${chain} JSON value`)
    }
    seen.add(value)
    try {
      if (Array.isArray(value)) return `[${value.map((item) => encode(item, seen)).join(',')}]`
      return `{${Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => `${JSON.stringify(key)}:${encode(item, seen)}`)
        .join(',')}}`
    } finally {
      seen.delete(value)
    }
  }

  return {
    encode: (value) => encode(value, new WeakSet()),
    parse: (text) => parseWith(text, (raw) => new NumberType(raw)),
  }
}
