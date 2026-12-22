import { parse } from 'lossless-json'
import { ErpcInvalidResponseError } from '../errors'

/** A JSON number kept as the digits the server sent. */
export interface ExactNumber {
  readonly value: string
}

export interface ExactJson<TNumber extends ExactNumber> {
  readonly encode: (value: unknown) => string
  readonly parse: (text: string) => unknown
  readonly isNumber: (value: unknown) => value is TNumber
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
export const createExactJson = <TNumber extends ExactNumber>(
  NumberType: new (value: string) => TNumber,
  chain: string,
  integerFits: (value: bigint) => boolean = () => true,
): ExactJson<TNumber> => {
  const isNumber = (value: unknown): value is TNumber => value instanceof NumberType

  const encode = (value: unknown, seen: WeakSet<object>): string => {
    if (isNumber(value)) return value.value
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
    isNumber,
    encode: (value) => encode(value, new WeakSet()),
    parse: (text) => parseWith(text, (raw) => new NumberType(raw)),
  }
}
