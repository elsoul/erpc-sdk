import {
  credentialVariants,
  ErpcInvalidResponseError,
  ErpcJsonRpcError,
  redactString,
} from '../errors'
import { BITCOIN_DOCUMENTED_METHODS } from '../generated/documented_rpc_methods'
import { UINT64_MAX } from '../shared/encoding'
import {
  BitcoinJsonNumber,
  bitcoinNumberTuple,
  canonicalizeBitcoinNumber,
  invalidResponse,
  isBitcoinJsonObject,
  type BitcoinJsonValue,
  type BitcoinNumberTuple,
} from './bitcoin_json'
import { listMethods } from './documented'
import type { JsonRpcErrorObject, JsonRpcId } from './types'

export {
  BITCOIN_RESPONSE_LIMITS,
  BitcoinJsonNumber,
  bitcoinNumberTuple,
  canonicalizeBitcoinNumber,
  decodeBitcoinJson,
  preflightBitcoinJson,
  type BitcoinJsonPrimitive,
  type BitcoinJsonValue,
  type BitcoinNumberTuple,
} from './bitcoin_json'

export const BITCOIN_RPC_METHODS = /* @__PURE__ */ listMethods(BITCOIN_DOCUMENTED_METHODS)

const INTEGER_PATTERN = /^(0|[1-9]\d*)$/u
const SIGNED_INTEGER_PATTERN = /^-?(0|[1-9]\d*)$/u

const hasOwn = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key)

const tuplesEqual = (left: BitcoinNumberTuple, right: BitcoinNumberTuple): boolean =>
  left.sign === right.sign &&
  left.coefficient === right.coefficient &&
  left.exponent10 === right.exponent10

const numericIdMatches = (
  actual: BitcoinJsonNumber,
  expected: number,
): boolean => {
  try {
    return tuplesEqual(
      bitcoinNumberTuple(actual),
      canonicalizeBitcoinNumber(String(expected)),
    )
  } catch {
    return false
  }
}

const responseIdMatches = (actual: unknown, expected: JsonRpcId): boolean => {
  if (typeof expected === 'string') return actual === expected
  return actual instanceof BitcoinJsonNumber && numericIdMatches(actual, expected)
}

const parseRpcCode = (value: unknown): number | undefined => {
  if (
    !(value instanceof BitcoinJsonNumber) ||
    !SIGNED_INTEGER_PATTERN.test(value.value)
  ) {
    return undefined
  }
  const result = Number(value.value)
  return Number.isSafeInteger(result) ? result : undefined
}

const redactionVariants = (config: BitcoinRedactionConfig): readonly string[] => {
  const values = [
    ...(config.credential === undefined ? [] : credentialVariants(config.credential)),
    ...(config.additionalCredentials ?? []),
  ]
  return [...new Set(values)].sort((left, right) => right.length - left.length)
}

const redactBitcoinValue = (
  value: unknown,
  variants: readonly string[],
  seen: WeakSet<object>,
  depth: number,
): unknown => {
  if (value instanceof BitcoinJsonNumber) return value
  if (typeof value === 'string') return redactString(value, variants)
  if (typeof value !== 'object' || value === null) return value
  if (depth >= 32 || seen.has(value)) return '[REDACTED]'

  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((item) => redactBitcoinValue(item, variants, seen, depth + 1))
  }

  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(result, redactString(key, variants), {
      configurable: true,
      enumerable: true,
      value: redactBitcoinValue(item, variants, seen, depth + 1),
      writable: true,
    })
  }
  return result
}

export interface BitcoinRedactionConfig {
  readonly credential?: string
  readonly additionalCredentials?: readonly string[]
}

export const redactBitcoinRpcError = (
  error: JsonRpcErrorObject,
  config: BitcoinRedactionConfig = {},
): JsonRpcErrorObject => {
  const variants = redactionVariants(config)
  if (variants.length === 0) return error
  const result: JsonRpcErrorObject = {
    code: error.code,
    message: redactString(error.message, variants),
    ...(error.data === undefined
      ? {}
      : { data: redactBitcoinValue(error.data, variants, new WeakSet(), 0) }),
  }
  return result
}

export const bitcoinResponseIdMatches = (
  response: BitcoinJsonValue,
  expectedId: JsonRpcId,
): boolean =>
  isBitcoinJsonObject(response) &&
  hasOwn(response, 'id') &&
  responseIdMatches(response.id, expectedId)

/** Throws the JSON-RPC error a response carries, if it carries one. */
export const throwBitcoinRpcError = (
  response: BitcoinJsonValue,
  redaction: BitcoinRedactionConfig = {},
): void => {
  if (!isBitcoinJsonObject(response)) throw invalidResponse()
  if (!hasOwn(response, 'error') || response.error === null) return
  if (!isBitcoinJsonObject(response.error)) throw invalidResponse()
  const code = parseRpcCode(response.error.code)
  if (code === undefined || typeof response.error.message !== 'string') {
    throw invalidResponse()
  }
  const error = redactBitcoinRpcError(
    {
      code,
      message: response.error.message,
      ...(hasOwn(response.error, 'data') ? { data: response.error.data } : {}),
    },
    redaction,
  )
  throw new ErpcJsonRpcError(error)
}

export const unwrapBitcoinRpcResponse = <TResult extends BitcoinJsonValue>(
  response: BitcoinJsonValue,
  expectedId: JsonRpcId,
  redaction: BitcoinRedactionConfig = {},
): TResult => {
  if (!bitcoinResponseIdMatches(response, expectedId)) throw invalidResponse()
  throwBitcoinRpcError(response, redaction)
  if (!isBitcoinJsonObject(response) || !hasOwn(response, 'result')) {
    throw invalidResponse()
  }
  return response.result as TResult
}

export const asBitcoinString = (value: BitcoinJsonValue): string => {
  if (typeof value !== 'string') throw invalidResponse()
  return value
}

export const asBitcoinBlockCount = (value: BitcoinJsonValue): bigint => {
  if (!(value instanceof BitcoinJsonNumber) || !INTEGER_PATTERN.test(value.value)) {
    throw invalidResponse()
  }
  try {
    const result = BigInt(value.value)
    if (result > UINT64_MAX) throw invalidResponse()
    return result
  } catch (error) {
    if (error instanceof ErpcInvalidResponseError) throw error
    throw invalidResponse()
  }
}
