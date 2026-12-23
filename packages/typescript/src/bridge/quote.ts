// The request for a quote, its answer, and the check of a quote that a caller
// passes back.

import {
  directionFacts,
  type DirectionFacts,
  type validateBridgeRoute,
} from './capabilities'
import { BridgeError, fail, type BridgeErrorCode } from './errors'
import { byteLength } from './http'
import {
  ensureQuoteDeadline,
  providerInvalid,
  quoteProviderStandard,
  requiredNode,
  validateProviderQuote,
} from './provider_quote'
import {
  deepFreeze,
  DEPENDENCIES,
  DIRECT_USDC_DEPENDENCIES,
  ETHEREUM_CHAIN_ID,
  EVM_ADDRESS,
  EVM_SIGNATURE,
  isRecord,
  MAX_QUOTES,
  MAX_RAW_QUOTE_BYTES,
  normalizePositiveUint64,
  normalizeSlippage,
  requireRecord,
  requireString,
  SOLANA_CHAIN_ID,
  SOLANA_JUPITER_V6,
} from './request'
import { objectValue } from './strict_json'
import type {
  JsonRecord,
  MayanSwiftV2Quote,
  MayanSwiftV2QuoteRequest,
  NormalizedBridgeConfig,
  ProviderResponse,
} from './types'

const QUOTE_KEYS = [
  'quoteKind',
  'providerId',
  'sourceChainId',
  'destinationChainId',
  'sourceTokenDeploymentId',
  'destinationTokenDeploymentId',
  'amountIn',
  'expectedAmountOut',
  'minimumAmountOut',
  'minimumReceived',
  'deadline',
  'slippageBps',
  'quoteId',
  'providerSignature',
  'sourceSwap',
  'dependencies',
  'quoteVerification',
  'rawSignedQuoteJson',
] as const
const SOURCE_SWAP_KEYS = [
  'required',
  'inputTokenDeploymentId',
  'intermediateTokenDeploymentId',
  'intermediateTokenAddress',
  'intermediateTokenStandard',
  'intermediateTokenDecimals',
  'providerMinimumAmount',
  'routerKind',
  'routerAddress',
] as const

export const exactObjectKeys = (
  value: JsonRecord,
  expected: readonly string[],
  code: BridgeErrorCode,
): void => {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    fail(code)
  }
}

export const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export const cloneQuote = (quote: MayanSwiftV2Quote): MayanSwiftV2Quote => {
  try {
    return JSON.parse(JSON.stringify(quote)) as MayanSwiftV2Quote
  } catch {
    return fail('BRIDGE_INVALID_ARGUMENT')
  }
}

export const validateNormalizedQuoteShape = (
  quote: unknown,
  code: BridgeErrorCode,
): MayanSwiftV2Quote => {
  const value = requireRecord(quote, code)
  exactObjectKeys(value, QUOTE_KEYS, code)
  if (value.quoteKind !== 'mayan-swift-v2' || value.providerId !== 'mayan-swift-v2') fail(code)
  const sourceChainId = requireString(value.sourceChainId, code)
  const destinationChainId = requireString(value.destinationChainId, code)
  const sourceTokenDeploymentId = requireString(value.sourceTokenDeploymentId, code)
  const destinationTokenDeploymentId = requireString(value.destinationTokenDeploymentId, code)
  let facts: DirectionFacts
  try {
    facts = directionFacts(
      sourceChainId,
      destinationChainId,
      sourceTokenDeploymentId,
      destinationTokenDeploymentId,
    )
  } catch (error) {
    if (error instanceof BridgeError && error.code === 'BRIDGE_UNSUPPORTED_ROUTE') {
      return fail(code)
    }
    throw error
  }
  if (
    sourceTokenDeploymentId !== facts.sourceTokenDeploymentId ||
    destinationTokenDeploymentId !== facts.destinationTokenDeploymentId
  ) fail(code)
  const amountIn = normalizePositiveUint64(value.amountIn, code)
  const expectedAmountOut = normalizePositiveUint64(value.expectedAmountOut, code)
  const minimumAmountOut = normalizePositiveUint64(value.minimumAmountOut, code)
  const minimumReceived = normalizePositiveUint64(value.minimumReceived, code)
  if (minimumAmountOut.value > expectedAmountOut.value || minimumReceived.value > minimumAmountOut.value) fail(code)
  const deadline = normalizePositiveUint64(value.deadline, code)
  const slippageBps = normalizeSlippage(value.slippageBps, code)
  if (value.quoteVerification !== 'provider-signed-not-locally-verified') fail(code)
  const quoteId = requireString(value.quoteId, code)
  if (!/^0x[0-9a-fA-F]{32}$/u.test(quoteId)) fail(code)
  const signature = requireString(value.providerSignature, code)
  if (!EVM_SIGNATURE.test(signature)) fail(code)
  const sourceSwap = requireRecord(value.sourceSwap, code)
  exactObjectKeys(sourceSwap, SOURCE_SWAP_KEYS, code)
  if (sourceSwap.required !== (facts.asset === 'eurc')) fail(code)
  if (
    sourceSwap.inputTokenDeploymentId !== (facts.asset === 'usdc'
      ? facts.sourceUsdcDeploymentId
      : facts.sourceTokenDeploymentId) ||
    sourceSwap.intermediateTokenDeploymentId !== facts.sourceUsdcDeploymentId
  ) fail(code)
  if (sourceSwap.intermediateTokenAddress !== facts.sourceUsdcAddress) fail(code)
  const providerStandard = quoteProviderStandard(facts)
  if (sourceSwap.intermediateTokenStandard !== providerStandard || sourceSwap.intermediateTokenDecimals !== 6) fail(code)
  const providerMinimumAmount = sourceSwap.providerMinimumAmount
  if (typeof providerMinimumAmount !== 'string' || providerMinimumAmount.length === 0) fail(code)
  let normalizedRouterAddress: string | null
  let normalizedRouterKind: 'provider-selected-evm' | 'jupiter-v6' | null
  if (facts.asset === 'usdc') {
    if (sourceSwap.routerKind !== null || sourceSwap.routerAddress !== null) fail(code)
    normalizedRouterAddress = null
    normalizedRouterKind = null
  } else if (facts.sourceChainId === ETHEREUM_CHAIN_ID) {
    const routerAddress = sourceSwap.routerAddress
    if (sourceSwap.routerKind !== 'provider-selected-evm' || typeof routerAddress !== 'string' || !EVM_ADDRESS.test(routerAddress) || /^0x0{40}$/iu.test(routerAddress)) return fail(code)
    normalizedRouterAddress = (routerAddress as string).toLowerCase()
    normalizedRouterKind = 'provider-selected-evm'
  } else if (sourceSwap.routerKind !== 'jupiter-v6' || sourceSwap.routerAddress !== SOLANA_JUPITER_V6) {
    return fail(code)
  } else {
    normalizedRouterAddress = SOLANA_JUPITER_V6
    normalizedRouterKind = 'jupiter-v6'
  }
  if (!Array.isArray(value.dependencies)) fail(code)
  const wantedDependencies = facts.asset === 'usdc'
    ? [...DIRECT_USDC_DEPENDENCIES]
    : facts.sourceChainId === SOLANA_CHAIN_ID
      ? [...DEPENDENCIES, 'jupiter-v6-source-swap']
      : [...DEPENDENCIES]
  if (stableJson(value.dependencies) !== stableJson(wantedDependencies)) fail(code)
  const rawSignedQuoteJson = requireString(value.rawSignedQuoteJson, code)
  if (byteLength(rawSignedQuoteJson) > MAX_RAW_QUOTE_BYTES) fail(code)
  return {
    quoteKind: 'mayan-swift-v2',
    providerId: 'mayan-swift-v2',
    sourceChainId,
    destinationChainId,
    sourceTokenDeploymentId: facts.sourceTokenDeploymentId,
    destinationTokenDeploymentId: facts.destinationTokenDeploymentId,
    amountIn: amountIn.source,
    expectedAmountOut: expectedAmountOut.source,
    minimumAmountOut: minimumAmountOut.source,
    minimumReceived: minimumReceived.source,
    deadline: deadline.source,
    slippageBps,
    quoteId: quoteId.toLowerCase(),
    providerSignature: signature.toLowerCase(),
    sourceSwap: {
      required: facts.asset === 'eurc',
      inputTokenDeploymentId: facts.asset === 'usdc'
        ? facts.sourceUsdcDeploymentId
        : facts.sourceTokenDeploymentId,
      intermediateTokenDeploymentId: facts.sourceUsdcDeploymentId,
      intermediateTokenAddress: facts.sourceUsdcAddress,
      intermediateTokenStandard: providerStandard,
      intermediateTokenDecimals: 6,
      providerMinimumAmount: providerMinimumAmount as string,
      routerKind: normalizedRouterKind,
      routerAddress: normalizedRouterAddress,
    },
    dependencies: wantedDependencies,
    quoteVerification: 'provider-signed-not-locally-verified',
    rawSignedQuoteJson,
  }
}

const quoteRequestBody = (route: ReturnType<typeof validateBridgeRoute>): string =>
  JSON.stringify({
    fromToken: route.facts.sourceTokenAddress,
    fromChain: route.facts.sourceName,
    toToken: route.facts.destinationTokenAddress,
    toChain: route.facts.destinationName,
    amountIn64: route.request.amountIn,
    slippageBps: route.request.slippageBps,
    swift: true,
    mctp: false,
    fastMctp: false,
    wormhole: false,
    monoChain: false,
    gasless: false,
    fullList: true,
    guaranteedOutput: true,
    gasDrop: 0,
  })

export const quoteFromResponse = (
  response: ProviderResponse,
  request: MayanSwiftV2QuoteRequest,
  facts: DirectionFacts,
  config: NormalizedBridgeConfig,
): readonly MayanSwiftV2Quote[] => {
  if (!isRecord(response.root.value) || response.root.objectEntries === undefined) {
    providerInvalid()
  }
  if (objectValue(response.root, 'success') !== true) providerInvalid()
  const quotesNode = requiredNode(response.root, 'quotes')
  const quoteNodes = quotesNode.arrayItems
  if (!quoteNodes || quoteNodes.length > MAX_QUOTES) return providerInvalid()
  const selected: MayanSwiftV2Quote[] = []
  for (const quoteNode of quoteNodes) {
    if (!isRecord(quoteNode.value)) continue
    if (
      quoteNode.value.type !== 'SWIFT' ||
      quoteNode.value.swiftVersion !== 'V2' ||
      quoteNode.value.gasless !== false
    ) continue
    const validated = validateProviderQuote(
      quoteNode,
      response.text,
      request,
      facts,
      config,
    )
    selected.push(validated.quote)
  }
  if (selected.length === 0) fail('BRIDGE_QUOTE_UNAVAILABLE')
  for (const quote of selected) {
    ensureQuoteDeadline(
      normalizePositiveUint64(quote.deadline, 'BRIDGE_PROVIDER_INVALID_RESPONSE').value,
      config.minimumQuoteValiditySeconds,
    )
  }
  return deepFreeze(selected)
}

export const quoteRequestBodyForRoute = (
  route: ReturnType<typeof validateBridgeRoute>,
): string => quoteRequestBody(route)
