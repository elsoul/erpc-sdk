// Sends a request to the provider, and checks each field of the quote it returns.

import type { DirectionFacts } from './capabilities'
import { BridgeError, fail } from './errors'
import {
  byteLength,
  cancelResponseBody,
  decodeResponseBody,
  requestSignal,
  throwIfRequestAborted,
  type RequestSignal,
} from './http'
import {
  deepFreeze,
  DEPENDENCIES,
  DIRECT_USDC_DEPENDENCIES,
  ETHEREUM_CHAIN_ID,
  EVM_ADDRESS,
  EVM_SIGNATURE,
  isRecord,
  MAX_RAW_QUOTE_BYTES,
  normalizeCanonicalUint64,
  normalizeEvmAddress,
  normalizePositiveUint64,
  providerAddressEquals,
  SOLANA_CHAIN_ID,
  SOLANA_JUPITER_V6,
} from './request'
import { objectEntry, objectValue, parseProviderResponse } from './strict_json'
import type {
  BridgeRequestOptions,
  JsonNode,
  MayanSwiftV2Quote,
  MayanSwiftV2QuoteRequest,
  NormalizedBridgeConfig,
  ProviderResponse,
} from './types'

interface ProviderRequestResult {
  readonly response: Response
  readonly controlled: RequestSignal
  readonly external: AbortSignal | undefined
}

export const providerRequest = async (
  config: NormalizedBridgeConfig,
  endpoint: URL,
  method: 'GET' | 'POST',
  body: string | undefined,
  includeBuilderKey: boolean,
  options: BridgeRequestOptions | undefined,
): Promise<ProviderRequestResult> => {
  if (options?.signal?.aborted) fail('BRIDGE_ABORTED')
  const controlled = requestSignal(config.timeoutMs, options?.signal)
  try {
    const headers: Record<string, string> = {}
    headers.accept = 'application/json'
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (includeBuilderKey && config.builderApiKey !== undefined) {
      headers['x-api-key'] = config.builderApiKey
    }
    let response: Response
    try {
      response = await config.fetch(endpoint, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal: controlled.signal,
        credentials: 'omit',
        redirect: 'manual',
      })
      if (controlled.timedOut()) fail('BRIDGE_TIMEOUT')
      if (options?.signal?.aborted) fail('BRIDGE_ABORTED')
    } catch {
      if (controlled.timedOut()) fail('BRIDGE_TIMEOUT')
      if (options?.signal?.aborted) fail('BRIDGE_ABORTED')
      return fail('BRIDGE_PROVIDER_TRANSPORT')
    }
    return {
      response: response as Response,
      controlled,
      external: options?.signal,
    }
  } catch (error) {
    controlled.cleanup()
    if (error instanceof BridgeError) throw error
    if (controlled.timedOut()) fail('BRIDGE_TIMEOUT')
    if (options?.signal?.aborted) fail('BRIDGE_ABORTED')
    return fail('BRIDGE_PROVIDER_TRANSPORT')
  }
}

const providerHttpStatus = (
  response: Response,
  kind: 'quote' | 'build' | 'status',
): void => {
  if (kind === 'status' && response.status === 404) fail('BRIDGE_STATUS_NOT_FOUND')
  // A browser hides the status of a redirect that is not followed: it reads as 0.
  if (response.status === 0 || (response.status >= 300 && response.status < 400)) {
    fail('BRIDGE_PROVIDER_TRANSPORT')
  }
  if (kind === 'build' && (response.status === 401 || response.status === 403)) {
    fail('BRIDGE_PROVIDER_AUTH_REQUIRED')
  }
  if (response.status !== 200 && response.status !== 201) {
    fail('BRIDGE_PROVIDER_HTTP', response.status)
  }
}

export const providerJson = async (
  request: ProviderRequestResult,
  kind: 'quote' | 'build' | 'status',
): Promise<ProviderResponse> => {
  try {
    providerHttpStatus(request.response, kind)
    const text = await decodeResponseBody(
      request.response,
      request.controlled,
      request.external,
    )
    throwIfRequestAborted(request.controlled, request.external)
    const parsed = parseProviderResponse(text)
    throwIfRequestAborted(request.controlled, request.external)
    return parsed
  } finally {
    cancelResponseBody(request.response)
    request.controlled.cleanup()
  }
}

export const providerInvalid = (): never => fail('BRIDGE_PROVIDER_INVALID_RESPONSE')

export const requiredNode = (node: JsonNode, key: string): JsonNode => {
  const child = objectEntry(node, key)
  if (!child) providerInvalid()
  return child as JsonNode
}

export const providerString = (
  node: JsonNode,
  key: string,
  allowEmpty = false,
): string => {
  const value = requiredNode(node, key).value
  if (typeof value !== 'string' || (!allowEmpty && value.length === 0)) {
    providerInvalid()
  }
  return value as string
}

export const providerBoolean = (node: JsonNode, key: string): boolean => {
  const value = requiredNode(node, key).value
  if (typeof value !== 'boolean') providerInvalid()
  return value as boolean
}

const providerNumber = (node: JsonNode, key: string): number => {
  const value = requiredNode(node, key).value
  if (typeof value !== 'number' || !Number.isFinite(value)) providerInvalid()
  return value as number
}

export const providerInteger = (node: JsonNode, key: string): number => {
  const value = providerNumber(node, key)
  if (!Number.isSafeInteger(value)) providerInvalid()
  return value
}

const providerAddress = (
  node: JsonNode,
  key: string,
  expected: string,
): string => {
  const value = providerString(node, key)
  if (!providerAddressEquals(value, expected)) providerInvalid()
  return EVM_ADDRESS.test(value) ? value.toLowerCase() : value
}

const providerUint64 = (
  node: JsonNode,
  key: string,
  positive: boolean,
): { readonly source: string; readonly value: bigint } => {
  const value = providerString(node, key)
  try {
    return positive
      ? normalizePositiveUint64(value, 'BRIDGE_PROVIDER_INVALID_RESPONSE')
      : normalizeCanonicalUint64(value, 'BRIDGE_PROVIDER_INVALID_RESPONSE')
  } catch (error) {
    if (error instanceof BridgeError) throw error
    return providerInvalid()
  }
}

const providerToken = (
  node: JsonNode,
  expected: {
    readonly address: string
    readonly standard: 'erc20' | 'spl'
    readonly chainId: number
    readonly wormholeChainId: number
    readonly mint: string
    readonly name: 'EuroC' | 'USD Coin'
  },
): void => {
  if (!isRecord(node.value)) providerInvalid()
  const contract = providerString(node, 'contract')
  if (!providerAddressEquals(contract, expected.address)) providerInvalid()
  const mint = providerString(node, 'mint', true)
  if (mint !== expected.mint) providerInvalid()
  const realOrigin = providerString(node, 'realOriginContractAddress')
  if (!providerAddressEquals(realOrigin, expected.address)) providerInvalid()
  if (providerString(node, 'name') !== expected.name) providerInvalid()
  if (providerString(node, 'standard') !== expected.standard) providerInvalid()
  if (providerInteger(node, 'chainId') !== expected.chainId) providerInvalid()
  if (providerInteger(node, 'wChainId') !== expected.wormholeChainId) providerInvalid()
  if (providerInteger(node, 'realOriginChainId') !== expected.wormholeChainId) providerInvalid()
  if (providerInteger(node, 'decimals') !== 6) providerInvalid()
}

export const quoteProviderStandard = (facts: DirectionFacts): 'erc20' | 'spl' =>
  facts.sourceChainId === ETHEREUM_CHAIN_ID ? 'erc20' : 'spl'

export interface ValidatedProviderQuote {
  readonly quote: MayanSwiftV2Quote
  readonly rawNode: JsonNode
  readonly deadlineValue: bigint
}

export const ensureQuoteDeadline = (
  deadlineValue: bigint,
  margin: number,
): void => {
  const now = BigInt(Math.floor(Date.now() / 1000))
  if (!Number.isSafeInteger(Number(now)) || deadlineValue < now + BigInt(margin)) {
    fail('BRIDGE_QUOTE_EXPIRED')
  }
}

export const validateProviderQuote = (
  node: JsonNode,
  text: string,
  request: MayanSwiftV2QuoteRequest,
  facts: DirectionFacts,
  config: NormalizedBridgeConfig,
): ValidatedProviderQuote => {
  if (!isRecord(node.value)) providerInvalid()
  const raw = text.slice(node.start, node.end)
  if (byteLength(raw) > MAX_RAW_QUOTE_BYTES) providerInvalid()
  if (providerString(node, 'type') !== 'SWIFT') providerInvalid()
  if (providerString(node, 'swiftVersion') !== 'V2') providerInvalid()
  if (providerBoolean(node, 'gasless')) providerInvalid()
  if (providerString(node, 'fromChain') !== facts.sourceName) providerInvalid()
  if (providerString(node, 'toChain') !== facts.destinationName) providerInvalid()
  if (providerInteger(node, 'slippageBps') !== request.slippageBps) providerInvalid()
  if (providerBoolean(node, 'onlyBridging')) providerInvalid()

  const effectiveAmount = providerUint64(node, 'effectiveAmountIn64', true)
  if (effectiveAmount.source !== request.amountIn) providerInvalid()
  const expectedAmountOut = providerUint64(node, 'expectedAmountOutBaseUnits', true)
  const minimumAmountOut = providerUint64(node, 'minAmountOutBaseUnits', true)
  const minimumReceived = providerUint64(node, 'minReceivedBaseUnits', true)
  if (minimumAmountOut.value > expectedAmountOut.value || minimumReceived.value > minimumAmountOut.value) {
    providerInvalid()
  }
  const deadline = providerUint64(node, 'deadline64', true)
  ensureQuoteDeadline(deadline.value, config.minimumQuoteValiditySeconds)

  const sourceToken = requiredNode(node, 'fromToken')
  const destinationToken = requiredNode(node, 'toToken')
  providerToken(sourceToken, {
    address: facts.sourceTokenAddress,
    standard: facts.sourceChainId === ETHEREUM_CHAIN_ID ? 'erc20' : 'spl',
    chainId: facts.sourceProviderChainId,
    wormholeChainId: facts.sourceWormholeChainId,
    mint: facts.sourceTokenMint,
    name: facts.sourceTokenName,
  })
  providerToken(destinationToken, {
    address: facts.destinationTokenAddress,
    standard: facts.destinationChainId === ETHEREUM_CHAIN_ID ? 'erc20' : 'spl',
    chainId: facts.destinationProviderChainId,
    wormholeChainId: facts.destinationWormholeChainId,
    mint: facts.destinationTokenMint,
    name: facts.destinationTokenName,
  })

  const sourceUsdcStandard = quoteProviderStandard(facts)
  if (providerAddress(node, 'swiftInputContract', facts.sourceUsdcAddress) !== facts.sourceUsdcAddress) {
    providerInvalid()
  }
  if (providerString(node, 'swiftInputContractStandard') !== sourceUsdcStandard) providerInvalid()
  if (providerInteger(node, 'swiftInputDecimals') !== 6) providerInvalid()
  if (providerAddress(node, 'swiftMayanContract', facts.swiftContract) !== facts.swiftContract) {
    providerInvalid()
  }

  const middleNode = requiredNode(node, 'minMiddleAmount')
  if (
    middleNode.rawNumber === undefined ||
    typeof middleNode.value !== 'number' ||
    !Number.isFinite(middleNode.value) ||
    middleNode.value <= 0
  ) {
    providerInvalid()
  }

  let routerAddress: string | null
  let routerKind: 'provider-selected-evm' | 'jupiter-v6' | null
  const evmRouter = objectValue(node, 'evmSwapRouterAddress')
  if (facts.asset === 'usdc') {
    if (evmRouter !== undefined && evmRouter !== null) providerInvalid()
    routerAddress = null
    routerKind = null
  } else if (facts.sourceChainId === ETHEREUM_CHAIN_ID) {
    routerAddress = normalizeEvmAddress(
      providerString(node, 'evmSwapRouterAddress'),
      'BRIDGE_PROVIDER_INVALID_RESPONSE',
    )
    routerKind = 'provider-selected-evm'
  } else {
    routerAddress = SOLANA_JUPITER_V6
    routerKind = 'jupiter-v6'
    if (evmRouter !== undefined && evmRouter !== null) providerInvalid()
  }

  const quoteId = providerString(node, 'quoteId')
  if (!/^0x[0-9a-fA-F]{32}$/u.test(quoteId)) providerInvalid()
  const signature = providerString(node, 'signature')
  if (!EVM_SIGNATURE.test(signature)) providerInvalid()

  const dependencies = facts.asset === 'usdc'
    ? [...DIRECT_USDC_DEPENDENCIES]
    : facts.sourceChainId === SOLANA_CHAIN_ID
      ? [...DEPENDENCIES, 'jupiter-v6-source-swap']
      : [...DEPENDENCIES]
  const quote: MayanSwiftV2Quote = {
    quoteKind: 'mayan-swift-v2',
    providerId: 'mayan-swift-v2',
    sourceChainId: request.sourceChainId,
    destinationChainId: request.destinationChainId,
    sourceTokenDeploymentId: request.sourceTokenDeploymentId,
    destinationTokenDeploymentId: request.destinationTokenDeploymentId,
    amountIn: effectiveAmount.source,
    expectedAmountOut: expectedAmountOut.source,
    minimumAmountOut: minimumAmountOut.source,
    minimumReceived: minimumReceived.source,
    deadline: deadline.source,
    slippageBps: request.slippageBps,
    quoteId: quoteId.toLowerCase(),
    providerSignature: signature.toLowerCase(),
    sourceSwap: {
      required: facts.asset === 'eurc',
      inputTokenDeploymentId: facts.asset === 'usdc'
        ? facts.sourceUsdcDeploymentId
        : facts.sourceTokenDeploymentId,
      intermediateTokenDeploymentId: facts.sourceUsdcDeploymentId,
      intermediateTokenAddress: facts.sourceUsdcAddress,
      intermediateTokenStandard: sourceUsdcStandard,
      intermediateTokenDecimals: 6,
      providerMinimumAmount: middleNode.rawNumber as string,
      routerKind,
      routerAddress,
    },
    dependencies,
    quoteVerification: 'provider-signed-not-locally-verified',
    rawSignedQuoteJson: raw,
  }
  return {
    quote: deepFreeze(quote),
    rawNode: node,
    deadlineValue: deadline.value,
  }
}
