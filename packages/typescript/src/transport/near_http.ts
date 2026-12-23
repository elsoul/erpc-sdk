import {
  directRedactionVariants,
  hostedRedactionVariants,
  ErpcInvalidResponseError,
  ErpcJsonRpcError,
  ErpcNotConfiguredError,
  redactJsonRpcError,
} from '../errors'
import { NEAR_BATCH_LIMIT } from '../generated/documented_rpc_methods'
import {
  NearJsonNumber,
  type NearJsonValue,
} from '../rpc/near'
import type {
  JsonRpcParams,
  RpcBatchCall,
  RpcSendOptions,
} from '../rpc/types'
import { UINT64_MAX } from '../shared/encoding'
import { sendBatch } from './batch'
import { createExactJson } from './exact_json'
import { wrapFetch } from './fetch'
import { postJson } from './post'

export interface NearHttpTransportConfig {
  readonly apiKey?: string
  readonly direct?: boolean
  readonly endpoint: URL
  readonly fetch: typeof globalThis.fetch
  readonly headers: Readonly<Record<string, string>>
  readonly timeoutMs: number
  readonly unavailableNamespace?: string
}

const JSON_CODEC = /* @__PURE__ */ createExactJson(
  NearJsonNumber,
  'NEAR',
  (value) => value >= 0n && value <= UINT64_MAX,
)
const isNearJsonNumber = (value: unknown): value is NearJsonNumber =>
  value instanceof NearJsonNumber

const defineOwn = <T>(
  target: Record<string, T>,
  key: string,
  value: T,
): void => {
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  })
}

const numericIdMatches = (actual: unknown, expected: number): boolean => {
  if (!isNearJsonNumber(actual) || !Number.isSafeInteger(expected)) return false
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/u.exec(actual.value)
  if (match === null) return false
  const sign = match[1] ?? ''
  const integer = match[2] ?? ''
  const fraction = match[3] ?? ''
  const exponent = Number(match[4] ?? '0')
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000) return false
  let digits = `${integer}${fraction}`.replace(/^0+/u, '') || '0'
  const scale = exponent - fraction.length
  if (scale >= 0) digits += '0'.repeat(scale)
  else {
    const decimalDigits = -scale
    if (decimalDigits >= digits.length) {
      if (/[^0]/u.test(digits)) return false
      digits = '0'
    } else if (/[^0]/u.test(digits.slice(-decimalDigits))) {
      return false
    } else {
      digits = digits.slice(0, -decimalDigits)
    }
  }
  digits = digits.replace(/^0+/u, '') || '0'
  return (sign === '-' && digits !== '0' ? '-' : '') + digits === String(expected)
}

const redactNearValue = (
  value: unknown,
  credential: string | undefined,
  additionalCredentials: readonly string[],
  seen: WeakSet<object>,
  depth: number,
): unknown => {
  if (value instanceof NearJsonNumber) return value
  if (typeof value === 'string') {
    return redactJsonRpcError(
      { code: 0, message: value },
      credential,
      additionalCredentials,
    ).message
  }
  if (typeof value !== 'object' || value === null) return value
  if (depth >= 32 || seen.has(value)) return '[REDACTED]'
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map((item) => redactNearValue(item, credential, additionalCredentials, seen, depth + 1))
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      const safeKey = redactJsonRpcError({ code: 0, message: key }, credential, additionalCredentials).message
      defineOwn(result, safeKey, redactNearValue(item, credential, additionalCredentials, seen, depth + 1))
    }
    return result
  } finally { seen.delete(value) }
}

const redactNearError = (
  error: { readonly code: number; readonly message: string; readonly data?: unknown },
  credential: string | undefined,
  additionalCredentials: readonly string[],
): { readonly code: number; readonly message: string; readonly data?: unknown } => {
  const message = redactJsonRpcError(error, credential, additionalCredentials).message
  return {
    code: error.code,
    message,
    ...(error.data === undefined
      ? {}
      : { data: redactNearValue(error.data, credential, additionalCredentials, new WeakSet(), 0) }),
  }
}

type NearJsonObject = { readonly [key: string]: NearJsonValue }

const jsonObject = (value: NearJsonValue | undefined): NearJsonObject => {
  if (
    typeof value !== 'object' || value === null ||
    Array.isArray(value) || isNearJsonNumber(value)
  ) {
    throw new ErpcInvalidResponseError()
  }
  return value as NearJsonObject
}

const throwNearError = (
  response: NearJsonObject,
  credential: string | undefined,
  additionalCredentials: readonly string[],
): void => {
  if (response.error === undefined) return
  const { code, message, data } = jsonObject(response.error)
  if (
    code === undefined || !isNearJsonNumber(code) ||
    !/^-?\d+$/u.test(code.value) || typeof message !== 'string' ||
    !Number.isSafeInteger(Number(code.value))
  ) {
    throw new ErpcInvalidResponseError()
  }
  throw new ErpcJsonRpcError(redactNearError({
    code: Number(code.value),
    message,
    ...(data === undefined ? {} : { data }),
  }, credential, additionalCredentials))
}

export class NearHttpTransport {
  readonly endpoint: string
  readonly maxBatchSize = NEAR_BATCH_LIMIT

  readonly #apiKey: string
  readonly #direct: boolean
  readonly #requestEndpoint: URL
  readonly #fetch: typeof globalThis.fetch
  readonly #headers: Readonly<Record<string, string>>
  readonly #timeoutMs: number
  readonly #unavailableNamespace: string | undefined
  readonly #redactionVariants: readonly string[]
  #nextId = 1

  constructor(config: NearHttpTransportConfig) {
    this.#apiKey = config.apiKey ?? ''
    this.#direct = config.direct ?? false
    this.#requestEndpoint = new URL(config.endpoint)
    this.#fetch = wrapFetch(config.fetch)
    this.#headers = config.headers
    this.#timeoutMs = config.timeoutMs
    this.#unavailableNamespace = config.unavailableNamespace
    const diagnostic = new URL(config.endpoint)
    diagnostic.pathname = '/'
    diagnostic.search = ''
    diagnostic.hash = ''
    this.endpoint = config.unavailableNamespace === undefined ? diagnostic.toString() : ''
    this.#redactionVariants = this.#direct
      ? directRedactionVariants(this.#requestEndpoint, this.#headers)
      : hostedRedactionVariants(this.#requestEndpoint, this.#headers)
  }

  async request<TResult>(
    method: string,
    params?: JsonRpcParams,
    options: RpcSendOptions = {},
  ): Promise<TResult> {
    this.#ensureConfigured()
    const id = this.#id()
    const response = await this.#post(
      { jsonrpc: '2.0', id, method, params },
      options,
    )
    return this.#unwrap(response, id) as TResult
  }

  async batch<TResult extends readonly unknown[]>(
    calls: readonly RpcBatchCall[],
    options: RpcSendOptions = {},
  ): Promise<TResult> {
    this.#ensureConfigured()
    const results = await sendBatch<NearJsonValue>(
      calls,
      this.maxBatchSize,
      () => this.#id(),
      {
        post: (requests) => this.#post(requests, options),
        idMatches: (response, id) => numericIdMatches(jsonObject(response).id, id),
        throwError: (response) => this.#throwError(jsonObject(response)),
        unwrap: (response, id) => this.#unwrap(response, id),
      },
    )
    return results as unknown as TResult
  }

  #id(): number {
    const id = this.#nextId
    this.#nextId = id >= Number.MAX_SAFE_INTEGER ? 1 : id + 1
    return id
  }

  #unwrap(value: NearJsonValue, id: number): NearJsonValue {
    const response = jsonObject(value)
    if (!numericIdMatches(response.id, id)) {
      throw new ErpcInvalidResponseError('ERPC returned an unexpected response id')
    }
    this.#throwError(response)
    if (response.result === undefined) throw new ErpcInvalidResponseError()
    return response.result
  }

  #throwError(response: NearJsonObject): void {
    if (this.#direct) throwNearError(response, undefined, this.#redactionVariants)
    else throwNearError(response, this.#apiKey, this.#redactionVariants)
  }

  async #post(body: unknown, options: RpcSendOptions): Promise<NearJsonValue> {
    const url = new URL(this.#requestEndpoint)
    if (!this.#direct) url.searchParams.set('api-key', this.#apiKey)
    const text = await postJson({
      body: JSON_CODEC.encode(body),
      fetch: this.#fetch,
      headers: this.#headers,
      options,
      secrets: {
        credential: this.#direct ? undefined : this.#apiKey,
        variants: this.#redactionVariants,
      },
      timeoutMs: this.#timeoutMs,
      url,
    })
    return JSON_CODEC.parse(text) as NearJsonValue
  }

  #ensureConfigured(): void {
    if (this.#unavailableNamespace !== undefined) throw new ErpcNotConfiguredError(this.#unavailableNamespace)
  }
}
