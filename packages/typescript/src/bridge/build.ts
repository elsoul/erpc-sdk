// The request for a transaction, and the check that its answer matches the quote.

import { validateBridgeRoute, type DirectionFacts } from './capabilities'
import { BridgeError, fail, type BridgeErrorCode } from './errors'
import {
  providerBoolean,
  providerInteger,
  providerInvalid,
  providerString,
  requiredNode,
  validateProviderQuote,
  type ValidatedProviderQuote,
} from './provider_quote'
import { cloneQuote, stableJson, validateNormalizedQuoteShape } from './quote'
import {
  deepFreeze,
  ETHEREUM_CHAIN_ID,
  ETHEREUM_PROVIDER_CHAIN_ID,
  EVM_ADDRESS,
  HEX_BYTES,
  isRecord,
  normalizeEvmAddress,
  providerAddressEquals,
  requireRecord,
  requireString,
  SOLANA_CHAIN_ID,
} from './request'
import { objectEntry, objectValue, parseProviderResponse } from './strict_json'
import type {
  JsonNode,
  JsonRecord,
  MayanEvmUnsignedTransaction,
  MayanSolanaUnsignedTransaction,
  MayanSwiftV2Build,
  MayanSwiftV2Quote,
  MayanSwiftV2UnsignedTransaction,
  NormalizedBridgeConfig,
  ProviderResponse,
} from './types'
import { decodeBase58, validateSolanaTransaction } from './wire'

export const buildRequestSnapshot = (
  value: unknown,
): { readonly quote: MayanSwiftV2Quote; readonly swapperAddress: unknown; readonly destinationAddress: unknown; readonly refundAddress: unknown } => {
  const request = requireRecord(value, 'BRIDGE_INVALID_ARGUMENT')
  const allowed = new Set(['quote', 'swapperAddress', 'destinationAddress', 'refundAddress'])
  if (Object.keys(request).some((key) => !allowed.has(key))) fail('BRIDGE_INVALID_ARGUMENT')
  if (!Object.hasOwn(request, 'quote') || !Object.hasOwn(request, 'swapperAddress') || !Object.hasOwn(request, 'destinationAddress')) {
    fail('BRIDGE_INVALID_ARGUMENT')
  }
  const rawQuote = request.quote
  if (!isRecord(rawQuote)) fail('BRIDGE_INVALID_ARGUMENT')
  let quote: MayanSwiftV2Quote
  try {
    quote = cloneQuote(rawQuote as MayanSwiftV2Quote)
  } catch {
    return fail('BRIDGE_INVALID_ARGUMENT')
  }
  return {
    quote,
    swapperAddress: request.swapperAddress,
    destinationAddress: request.destinationAddress,
    refundAddress: request.refundAddress,
  }
}

export const normalizeChainAddress = (
  value: unknown,
  chainId: string,
  code: BridgeErrorCode,
): string => {
  if (chainId === ETHEREUM_CHAIN_ID) return normalizeEvmAddress(value, code)
  const address = requireString(value, code)
  decodeBase58(address, 32, code)
  return address
}

const isCanonicalSolanaAddress = (value: unknown): boolean => {
  if (typeof value !== 'string') return false
  try {
    decodeBase58(value, 32, 'BRIDGE_INVALID_ARGUMENT')
    return true
  } catch {
    return false
  }
}

export const rejectAddressFromOtherChain = (
  value: unknown,
  expectedChainId: string,
): void => {
  const isEvm =
    typeof value === 'string' &&
    EVM_ADDRESS.test(value) &&
    !/^0x0{40}$/iu.test(value)
  const isSolana = isCanonicalSolanaAddress(value)
  if (
    (expectedChainId === ETHEREUM_CHAIN_ID && isSolana) ||
    (expectedChainId === SOLANA_CHAIN_ID && isEvm)
  ) {
    fail('BRIDGE_QUOTE_MISMATCH')
  }
}

export const normalizeDestinationAddress = (
  value: unknown,
  destinationChainId: string,
): string => {
  return normalizeChainAddress(value, destinationChainId, 'BRIDGE_INVALID_ARGUMENT')
}

export const buildRouteFromQuote = (
  quote: MayanSwiftV2Quote,
): { readonly route: ReturnType<typeof validateBridgeRoute>; readonly normalizedQuote: MayanSwiftV2Quote } => {
  let normalizedQuote: MayanSwiftV2Quote
  try {
    normalizedQuote = validateNormalizedQuoteShape(quote, 'BRIDGE_QUOTE_MISMATCH')
  } catch (error) {
    if (error instanceof BridgeError) throw error
    return fail('BRIDGE_QUOTE_MISMATCH')
  }
  if (stableJson(quote) !== stableJson(normalizedQuote)) fail('BRIDGE_QUOTE_MISMATCH')
  const route = validateBridgeRoute({
    sourceChainId: normalizedQuote.sourceChainId,
    destinationChainId: normalizedQuote.destinationChainId,
    sourceTokenDeploymentId: normalizedQuote.sourceTokenDeploymentId,
    destinationTokenDeploymentId: normalizedQuote.destinationTokenDeploymentId,
    amountIn: normalizedQuote.amountIn,
    slippageBps: normalizedQuote.slippageBps,
  })
  return { route, normalizedQuote }
}

export const validateRawQuoteForBuild = (
  quote: MayanSwiftV2Quote,
  route: ReturnType<typeof validateBridgeRoute>,
  config: NormalizedBridgeConfig,
): MayanSwiftV2Quote => {
  let response: ProviderResponse
  try {
    response = parseProviderResponse(quote.rawSignedQuoteJson)
  } catch (error) {
    if (error instanceof BridgeError && error.code === 'BRIDGE_QUOTE_EXPIRED') throw error
    return fail('BRIDGE_QUOTE_MISMATCH')
  }
  if (
    !isRecord(response.root.value) ||
    response.root.start !== 0 ||
    response.root.end !== response.text.length
  ) {
    fail('BRIDGE_QUOTE_MISMATCH')
  }
  let rebuilt: ValidatedProviderQuote
  try {
    rebuilt = validateProviderQuote(
      response.root,
      response.text,
      route.request,
      route.facts,
      config,
    )
  } catch (error) {
    if (error instanceof BridgeError && error.code === 'BRIDGE_QUOTE_EXPIRED') throw error
    return fail('BRIDGE_QUOTE_MISMATCH')
  }
  if (stableJson(rebuilt.quote) !== stableJson(quote)) {
    fail('BRIDGE_QUOTE_MISMATCH')
  }
  return deepFreeze(quote)
}

const numericZero = (value: unknown): boolean => {
  if (typeof value === 'number') return Number.isFinite(value) && value === 0
  if (typeof value !== 'string') return false
  if (value === '0') return true
  return /^0x0+$/iu.test(value)
}

const validateEvmBuildResult = (
  wrapper: JsonNode,
  swapperAddress: string,
  facts: DirectionFacts,
): MayanEvmUnsignedTransaction => {
  const forwarderAddress = facts.forwarderAddress ?? providerInvalid()
  const forwarderFunctionSelector = facts.forwarderFunctionSelector ?? providerInvalid()
  if (providerString(wrapper, 'chainCategory') !== 'evm') providerInvalid()
  if (providerString(wrapper, 'quoteType') !== 'SWIFT') providerInvalid()
  if (providerBoolean(wrapper, 'gasless')) providerInvalid()
  const transaction = requiredNode(wrapper, 'transaction')
  if (!isRecord(transaction.value)) providerInvalid()
  const to = providerString(transaction, 'to')
  if (!providerAddressEquals(to, forwarderAddress)) providerInvalid()
  const chainId = providerInteger(transaction, 'chainId')
  if (chainId !== ETHEREUM_PROVIDER_CHAIN_ID) providerInvalid()
  if (!numericZero(objectValue(transaction, 'value'))) providerInvalid()
  const data = providerString(transaction, 'data').toLowerCase()
  const minimumWords = facts.asset === 'usdc' ? 10 : 13
  if (
    !HEX_BYTES.test(data) ||
    data.length % 2 !== 0 ||
    !data.startsWith(forwarderFunctionSelector) ||
    data.length < 2 + 8 + minimumWords * 64
  ) {
    providerInvalid()
  }
  return {
    kind: 'evm-unsigned-transaction',
    chainId: 'eip155:1',
    from: swapperAddress,
    to: forwarderAddress,
    data,
    value: '0',
  }
}

const validateSolanaBuildResult = (
  wrapper: JsonNode,
  swapperAddress: string,
): MayanSolanaUnsignedTransaction => {
  if (providerString(wrapper, 'chainCategory') !== 'svm') providerInvalid()
  if (providerString(wrapper, 'quoteType') !== 'SWIFT') providerInvalid()
  const gaslessNode = objectEntry(wrapper, 'gasless')
  if (gaslessNode !== undefined && gaslessNode.value !== false) providerInvalid()
  const transaction = requiredNode(wrapper, 'transaction')
  const encoded = validateSolanaTransaction(transaction.value, swapperAddress)
  return {
    kind: 'solana-v0-unsigned-transaction',
    chainId: SOLANA_CHAIN_ID,
    feePayer: swapperAddress,
    transactionBase64: encoded,
  }
}

export const validateBuildResponse = (
  response: ProviderResponse,
  quote: MayanSwiftV2Quote,
  facts: DirectionFacts,
  swapperAddress: string,
): MayanSwiftV2Build => {
  if (!isRecord(response.root.value) || objectValue(response.root, 'success') !== true) {
    fail('BRIDGE_BUILD_INVALID')
  }
  const wrapper = requiredNode(response.root, 'transaction')
  if (!isRecord(wrapper.value)) fail('BRIDGE_BUILD_INVALID')
  const signers = objectValue(wrapper, 'signers')
  if (signers !== undefined && signers !== null && (!Array.isArray(signers) || signers.length !== 0)) {
    fail('BRIDGE_BUILD_INVALID')
  }
  const swapMessageV0Params = objectValue(wrapper, 'swapMessageV0Params')
  if (swapMessageV0Params !== undefined && swapMessageV0Params !== null) {
    fail('BRIDGE_BUILD_INVALID')
  }

  let transaction: MayanSwiftV2UnsignedTransaction
  try {
    transaction = facts.sourceChainId === ETHEREUM_CHAIN_ID
      ? validateEvmBuildResult(wrapper, swapperAddress, facts)
      : validateSolanaBuildResult(wrapper, swapperAddress)
  } catch (error) {
    if (error instanceof BridgeError) {
      if (error.code === 'BRIDGE_BUILD_INVALID') throw error
      return fail('BRIDGE_BUILD_INVALID')
    }
    return fail('BRIDGE_BUILD_INVALID')
  }
  return deepFreeze({
    buildKind: 'mayan-swift-v2-unsigned' as const,
    providerId: 'mayan-swift-v2' as const,
    quote,
    sourceChainId: quote.sourceChainId,
    destinationChainId: quote.destinationChainId,
    transaction,
    allowance: facts.sourceChainId === ETHEREUM_CHAIN_ID
      ? {
          tokenDeploymentId: facts.sourceTokenDeploymentId,
          tokenAddress: facts.sourceTokenAddress,
          owner: swapperAddress,
          spender: facts.forwarderAddress as string,
          requiredAmount: quote.amountIn,
        }
      : null,
    validation: {
      level: 'structural' as const,
      quoteSignatureLocallyVerified: false as const,
      transactionSemanticsLocallyVerified: false as const,
      settlementLocallyVerified: false as const,
    },
    rawProviderBuildJson: response.text,
  })
}

export const buildBody = (
  quote: MayanSwiftV2Quote,
  sourceChainId: string,
  swapperAddress: string,
  destinationAddress: string,
  refundAddress: string | undefined,
): string => {
  const params: JsonRecord = {
    swapperAddress,
    destinationAddress,
  }
  if (sourceChainId === ETHEREUM_CHAIN_ID) params.signerChainId = 1
  if (refundAddress !== undefined) params.swiftRefundAddress = refundAddress
  return `{"quote":${quote.rawSignedQuoteJson},"params":${JSON.stringify(params)}}`
}
