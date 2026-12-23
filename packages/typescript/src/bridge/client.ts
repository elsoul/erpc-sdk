// The calls of the bridge client.

import {
  buildLocalUnsigned as buildLocalUnsignedRequest,
  prepareSourceSwap as prepareSourceSwapRequest,
  type MayanSwiftV2LocalBuild,
  type MayanSwiftV2LocalBuildRequest,
  type MayanSwiftV2LocalContext,
  type MayanSwiftV2LocalRuntimeConfig,
  type MayanSwiftV2SourceSwapPlan,
} from '../bridge_local'
import { endpointWithPath } from '../config/endpoints'
import { deepFreeze } from '../shared/values'
import {
  buildBody,
  buildRequestSnapshot,
  buildRouteFromQuote,
  normalizeChainAddress,
  normalizeDestinationAddress,
  rejectAddressFromOtherChain,
  validateBuildResponse,
  validateRawQuoteForBuild,
} from './build'
import { validateBridgeRoute } from './capabilities'
import { BridgeError, fail } from './errors'
import { normalizeBridgeConfig } from './http'
import { ensureQuoteDeadline, providerJson, providerRequest } from './provider_quote'
import { quoteFromResponse, quoteRequestBodyForRoute } from './quote'
import { normalizePositiveUint64 } from './request'
import { normalizeStatusRequest, statusFromResponse } from './status'
import type {
  BridgeRequestOptions,
  MayanSwiftV2BridgeConfig,
  MayanSwiftV2Build,
  MayanSwiftV2BuildRequest,
  MayanSwiftV2Quote,
  MayanSwiftV2QuoteRequest,
  MayanSwiftV2Status,
  MayanSwiftV2StatusRequest,
  NormalizedBridgeConfig,
} from './types'

export interface MayanSwiftV2BridgeClient {
  quoteExactInput(
    request: MayanSwiftV2QuoteRequest,
    options?: BridgeRequestOptions,
  ): Promise<readonly MayanSwiftV2Quote[]>
  buildUnsigned(
    request: MayanSwiftV2BuildRequest,
    options?: BridgeRequestOptions,
  ): Promise<MayanSwiftV2Build>
  getStatus(
    request: MayanSwiftV2StatusRequest,
    options?: BridgeRequestOptions,
  ): Promise<MayanSwiftV2Status>
  prepareSourceSwap(
    context: MayanSwiftV2LocalContext,
    options?: BridgeRequestOptions,
  ): Promise<MayanSwiftV2SourceSwapPlan>
  buildLocalUnsigned(
    request: MayanSwiftV2LocalBuildRequest,
    options?: BridgeRequestOptions,
  ): Promise<MayanSwiftV2LocalBuild>
  close(): void
}

export type BridgeClient = MayanSwiftV2BridgeClient

export class MayanSwiftV2BridgeClient implements MayanSwiftV2BridgeClient {
  readonly #config: NormalizedBridgeConfig

  constructor(config?: MayanSwiftV2BridgeConfig) {
    this.#config = normalizeBridgeConfig(config)
  }

  async quoteExactInput(
    request: MayanSwiftV2QuoteRequest,
    options?: BridgeRequestOptions,
  ): Promise<readonly MayanSwiftV2Quote[]> {
    const route = validateBridgeRoute(request)
    const response = await providerRequest(
      this.#config,
      endpointWithPath(this.#config.builderEndpoint, '/quote'),
      'POST',
      quoteRequestBodyForRoute(route),
      false,
      options,
    )
    const parsed = await providerJson(response, 'quote')
    const quotes = quoteFromResponse(parsed, route.request, route.facts, this.#config)
    return deepFreeze([...quotes])
  }

  async buildUnsigned(
    request: MayanSwiftV2BuildRequest,
    options?: BridgeRequestOptions,
  ): Promise<MayanSwiftV2Build> {
    const snapshot = buildRequestSnapshot(request)
    const { route, normalizedQuote } = buildRouteFromQuote(snapshot.quote)
    rejectAddressFromOtherChain(snapshot.swapperAddress, route.facts.sourceChainId)
    const sourceAddress = normalizeChainAddress(
      snapshot.swapperAddress,
      route.facts.sourceChainId,
      'BRIDGE_INVALID_ARGUMENT',
    )
    const destinationAddress = normalizeDestinationAddress(
      snapshot.destinationAddress,
      route.facts.destinationChainId,
    )
    let refundAddress: string | undefined
    if (snapshot.refundAddress !== undefined) {
      refundAddress = normalizeChainAddress(
        snapshot.refundAddress,
        route.facts.sourceChainId,
        'BRIDGE_INVALID_ARGUMENT',
      )
    }
    if (
      this.#config.builderApiKey === undefined &&
      !this.#config.allowUnauthenticatedBuild
    ) {
      fail('BRIDGE_PROVIDER_AUTH_REQUIRED')
    }
    const quote = validateRawQuoteForBuild(normalizedQuote, route, this.#config)
    const response = await providerRequest(
      this.#config,
      endpointWithPath(this.#config.builderEndpoint, '/build'),
      'POST',
      buildBody(quote, route.facts.sourceChainId, sourceAddress, destinationAddress, refundAddress),
      true,
      options,
    )
    const parsed = await providerJson(response, 'build')
    ensureQuoteDeadline(
      normalizePositiveUint64(quote.deadline, 'BRIDGE_QUOTE_EXPIRED').value,
      this.#config.minimumQuoteValiditySeconds,
    )
    return validateBuildResponse(parsed, quote, route.facts, sourceAddress)
  }

  async getStatus(
    request: MayanSwiftV2StatusRequest,
    options?: BridgeRequestOptions,
  ): Promise<MayanSwiftV2Status> {
    const normalized = normalizeStatusRequest(request)
    const response = await providerRequest(
      this.#config,
      endpointWithPath(
        this.#config.explorerEndpoint,
        `/swap/trx/${encodeURIComponent(normalized.sourceTransactionHash)}`,
      ),
      'GET',
      undefined,
      false,
      options,
    )
    const parsed = await providerJson(response, 'status')
    return statusFromResponse(parsed, normalized)
  }

  async prepareSourceSwap(
    context: MayanSwiftV2LocalContext,
    options?: BridgeRequestOptions,
  ): Promise<MayanSwiftV2SourceSwapPlan> {
    return prepareSourceSwapRequest(context, this.#localRuntime(), options)
  }

  async buildLocalUnsigned(
    request: MayanSwiftV2LocalBuildRequest,
    options?: BridgeRequestOptions,
  ): Promise<MayanSwiftV2LocalBuild> {
    return buildLocalUnsignedRequest(request, this.#localRuntime(), options)
  }

  #localRuntime(): MayanSwiftV2LocalRuntimeConfig {
    return {
      localBuild: this.#config.localBuild,
      fetch: this.#config.fetch,
      timeoutMs: this.#config.timeoutMs,
      minimumQuoteValiditySeconds: this.#config.minimumQuoteValiditySeconds,
      validateQuote: (quote, invalidCode) => {
        try {
          const { route, normalizedQuote } = buildRouteFromQuote(quote)
          const validationQuote = /[ \t\r\n]$/u.test(normalizedQuote.rawSignedQuoteJson)
            ? {
                ...normalizedQuote,
                rawSignedQuoteJson: normalizedQuote.rawSignedQuoteJson.replace(/[ \t\r\n]+$/gu, ''),
              }
            : normalizedQuote
          validateRawQuoteForBuild(validationQuote, route, this.#config)
          return quote
        } catch (error) {
          if (error instanceof BridgeError && error.code === 'BRIDGE_QUOTE_EXPIRED') {
            throw error
          }
          return fail(invalidCode)
        }
      },
      fail,
    }
  }

  close(): void {
    // This client owns no external sockets or HTTP agent; close is intentionally
    // idempotent and leaves an injected fetch implementation untouched.
  }
}

export const createMayanSwiftV2BridgeClient = (
  config?: MayanSwiftV2BridgeConfig,
): MayanSwiftV2BridgeClient => new MayanSwiftV2BridgeClient(config)
