import { endpointWithPath } from '../config/endpoints'
import { directRedactionVariants, ErpcNotConfiguredError, hostedRedactionVariants } from '../errors'
import {
  TronJsonNumber,
  type TronHttpApi,
  type TronJsonValue,
  type TronRequestBody,
} from '../rpc/tron'
import type { RpcSendOptions } from '../rpc/types'
import { createExactJson } from './exact_json'
import { wrapFetch } from './fetch'
import { postJson } from './post'

const JSON_CODEC = /* @__PURE__ */ createExactJson(TronJsonNumber, 'TRON')

export interface TronHttpTransportConfig {
  /** Sent as the `api-key` query of a hosted endpoint; absent for a direct one. */
  readonly apiKey?: string
  readonly endpoint: URL
  readonly fetch: typeof globalThis.fetch
  readonly headers: Readonly<Record<string, string>>
  readonly timeoutMs: number
  readonly unavailableNamespace?: string
}

/** The TRON HTTP API: one POST per call, to a path under the endpoint. */
export class TronHttpTransport implements TronHttpApi {
  readonly endpoint: string
  readonly #config: TronHttpTransportConfig
  readonly #fetch: typeof globalThis.fetch

  constructor(config: TronHttpTransportConfig) {
    this.#config = config
    this.#fetch = wrapFetch(config.fetch)
    this.endpoint = config.unavailableNamespace === undefined
      ? new URL('/', config.endpoint).toString()
      : ''
  }

  async post(
    path: string,
    body: TronRequestBody,
    options: RpcSendOptions = {},
  ): Promise<TronJsonValue> {
    const { apiKey, endpoint, headers, timeoutMs, unavailableNamespace } = this.#config
    if (unavailableNamespace !== undefined) {
      throw new ErpcNotConfiguredError(unavailableNamespace)
    }
    const url = endpointWithPath(endpoint, path)
    if (apiKey !== undefined) url.searchParams.set('api-key', apiKey)
    const text = await postJson({
      body: JSON_CODEC.encode(body),
      fetch: this.#fetch,
      headers,
      options,
      secrets: {
        credential: apiKey,
        variants: apiKey === undefined
          ? directRedactionVariants(endpoint, headers)
          : hostedRedactionVariants(endpoint, headers),
      },
      timeoutMs,
      url,
    })
    return JSON_CODEC.parse(text) as TronJsonValue
  }
}
