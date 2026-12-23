// The calls of the swap client.

import type { RpcSendOptions } from '../rpc/types'
import { executionCapabilityFor, SUPPORTED_QUOTE_ADAPTER } from './capabilities'
import { swapFail } from './errors'
import { prepareExecutionContext } from './execution'
import { calculateQuote, quoteResult, transportForNormalized } from './quote'
import { normalizeExecutionRequest, normalizeQuoteRequest } from './request'
import { simulateExecutionContext } from './simulation'
import { assertFreshness, readEvmState } from './state'
import type {
  ExactInputQuoteRequest,
  ExactInputQuoteResult,
  ExactInputSwapPreparation,
  ExactInputSwapSimulation,
  PrepareExactInputSwapRequest,
  SwapClient,
  SwapClientOptions,
} from './types'

const quoteExactInputWithTransports = async (
  request: unknown,
  options: SwapClientOptions,
  requestOptions?: RpcSendOptions,
): Promise<ExactInputQuoteResult> => {
  const normalized = normalizeQuoteRequest(request)
  if (normalized.pool.adapter.kind !== SUPPORTED_QUOTE_ADAPTER) {
    swapFail('SWAP_UNSUPPORTED_ADAPTER')
  }
  const selectedTransport = transportForNormalized(normalized, options)
  const state = await readEvmState(
    selectedTransport,
    normalized,
    options.clock,
    requestOptions,
  )
  // Repeat freshness immediately before decoding the quote result so the
  // private test clock and the real wall clock cannot silently drift.
  assertFreshness(state, normalized.freshness, options.clock)
  return quoteResult(normalized, state, calculateQuote(normalized, state))
}

const prepareExactInputSwapWithTransports = async (
  request: unknown,
  options: SwapClientOptions,
  requestOptions?: RpcSendOptions,
): Promise<ExactInputSwapPreparation> => {
  const normalized = normalizeExecutionRequest(request, options.clock)
  const capability = executionCapabilityFor(normalized.normalized)
  const transport = transportForNormalized(normalized.normalized, options)
  const context = await prepareExecutionContext(
    normalized,
    capability,
    transport,
    options,
    requestOptions,
  )
  return context.preparation
}

const simulateExactInputSwapWithTransports = async (
  request: unknown,
  options: SwapClientOptions,
  requestOptions?: RpcSendOptions,
): Promise<ExactInputSwapSimulation> => {
  const normalized = normalizeExecutionRequest(request, options.clock)
  const capability = executionCapabilityFor(normalized.normalized)
  const transport = transportForNormalized(normalized.normalized, options)
  const context = await prepareExecutionContext(
    normalized,
    capability,
    transport,
    options,
    requestOptions,
  )
  return simulateExecutionContext(context, options, requestOptions)
}

/** Internal constructor used by the configured client and package tests. */
export const createSwapClient = (options: SwapClientOptions): SwapClient =>
  Object.freeze({
    quoteExactInput: (
      request: ExactInputQuoteRequest,
      requestOptions?: RpcSendOptions,
    ) => quoteExactInputWithTransports(request, options, requestOptions),
    prepareExactInputSwap: (
      request: PrepareExactInputSwapRequest,
      requestOptions?: RpcSendOptions,
    ) => prepareExactInputSwapWithTransports(request, options, requestOptions),
    simulateExactInputSwap: (
      request: PrepareExactInputSwapRequest,
      requestOptions?: RpcSendOptions,
    ) => simulateExactInputSwapWithTransports(request, options, requestOptions),
  })
