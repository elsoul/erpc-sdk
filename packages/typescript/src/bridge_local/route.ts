// The route of a quote, and its decimal amounts read exactly.

import { BRIDGE_CAPABILITIES } from '../bridge/capabilities'
import {
  catalogTokenMatches,
  ETHEREUM_CHAIN_ID,
  providerStandard,
  SOLANA_CHAIN_ID,
  SOLANA_JUPITER_V6,
} from '../bridge/request'
import { objectEntry } from '../bridge/strict_json'
import type { BridgeCapability, MayanSwiftV2Quote } from '../bridge/types'
import { EVM_ADDRESS, HEX_BYTES, UINT64_MAX } from '../shared/encoding'
import { getTokenDeployment } from '../token_catalog'
import { uint64 } from './address'
import { hexToBytes, parseJsonNode, parseJsonObject } from './encoding'
import { MAX_ROUTER_CALLDATA_BYTES, PLAIN_DECIMAL } from './types'

const routeForQuote = (quote: MayanSwiftV2Quote): BridgeCapability => {
  const route = BRIDGE_CAPABILITIES.find((entry) =>
    entry.sourceChainId === quote.sourceChainId &&
    entry.destinationChainId === quote.destinationChainId &&
    entry.sourceTokenDeploymentId === quote.sourceTokenDeploymentId &&
    entry.destinationTokenDeploymentId === quote.destinationTokenDeploymentId)
  if (!route) throw new Error('route')
  return route
}

export const sourceIsUsdc = (route: BridgeCapability): boolean =>
  route.bridgeCapabilityId.includes('-usdc-')

const assertCatalogToken = (
  deploymentId: string,
  chainId: string,
  address: string,
  standard: string,
): void => {
  const token = getTokenDeployment(deploymentId)
  if (!catalogTokenMatches(token, { deploymentId, chainId, address, standard, decimals: 6 })) {
    throw new Error('token')
  }
}

export const validateLocalRoute = (quote: MayanSwiftV2Quote): BridgeCapability => {
  const route = routeForQuote(quote)
  if (route.providerId !== 'mayan-swift-v2' || route.status !== 'active') throw new Error('route')
  assertCatalogToken(route.sourceTokenDeploymentId, route.sourceChainId, route.sourceTokenAddress, route.sourceTokenStandard)
  assertCatalogToken(route.destinationTokenDeploymentId, route.destinationChainId, route.destinationTokenAddress, route.destinationTokenStandard)
  assertCatalogToken(route.sourceUsdcDeploymentId, route.sourceChainId, route.sourceUsdcAddress, route.sourceUsdcStandard)
  if (quote.sourceSwap.required !== !sourceIsUsdc(route)) throw new Error('quote')
  if (
    quote.sourceSwap.inputTokenDeploymentId !== route.sourceTokenDeploymentId ||
    quote.sourceSwap.intermediateTokenDeploymentId !== route.sourceUsdcDeploymentId ||
    quote.sourceSwap.intermediateTokenAddress !== route.sourceUsdcAddress ||
    quote.sourceSwap.intermediateTokenStandard !== providerStandard(route.sourceChainId) ||
    quote.sourceSwap.intermediateTokenDecimals !== 6
  ) throw new Error('quote')
  if (sourceIsUsdc(route)) {
    if (quote.sourceSwap.routerKind !== null || quote.sourceSwap.routerAddress !== null) throw new Error('quote')
    if (JSON.stringify(quote.dependencies) !== JSON.stringify(route.dependencies)) throw new Error('quote')
  } else if (
    (route.sourceChainId === ETHEREUM_CHAIN_ID &&
      (quote.sourceSwap.routerKind !== 'provider-selected-evm' || quote.sourceSwap.routerAddress === null)) ||
    (route.sourceChainId === SOLANA_CHAIN_ID &&
      (quote.sourceSwap.routerKind !== 'jupiter-v6' || quote.sourceSwap.routerAddress !== SOLANA_JUPITER_V6)) ||
    JSON.stringify(quote.dependencies) !== JSON.stringify(route.dependencies)
  ) throw new Error('quote')
  const raw = parseJsonObject(quote.rawSignedQuoteJson)
  if (raw.swiftWrapAndLock !== undefined && raw.swiftWrapAndLock !== false) throw new Error('quote')
  // An order here brings no gas along and pays no fee to a third party, so a quote must say so.
  for (const key of ['gasDrop', 'referrerBps', 'protocolBps']) {
    if (raw[key] !== 0 && raw[key] !== '0') throw new Error('quote')
  }
  if (!sourceIsUsdc(route) && route.sourceChainId === ETHEREUM_CHAIN_ID) {
    if (
      raw.evmSwapRouterAddress !== undefined &&
      !rawAddressEquals(raw.evmSwapRouterAddress, quote.sourceSwap.routerAddress ?? '')
    ) throw new Error('quote')
    const calldata = raw.evmSwapRouterCalldata ?? undefined
    if (calldata !== undefined && (
      typeof calldata !== 'string' ||
      !HEX_BYTES.test(calldata) ||
      calldata === '0x' ||
      hexToBytes(calldata).length > MAX_ROUTER_CALLDATA_BYTES
    )) throw new Error('quote')
  }
  const mode = raw.swiftAuctionMode
  if (mode !== 2 && mode !== 3) throw new Error('quote')
  if (mode !== (sourceIsUsdc(route) ? 3 : 2)) throw new Error('quote')
  if (mode === 3 && (raw.expectedAmountOutBaseUnits !== raw.minAmountOutBaseUnits || raw.minAmountOutBaseUnits !== raw.minReceivedBaseUnits)) throw new Error('quote')
  priorityFeeOf(raw)
  if (Object.hasOwn(raw, 'memoHex')) throw new Error('quote')
  const forbidden = ['customPayload', 'referrer', 'referrerAddress', 'swiftRefundAddress', 'permit', 'approval', 'approvalBatch', 'separateSwapTx', 'jito', 'extraInstructions']
  for (const key of forbidden) if (Object.hasOwn(raw, key) && raw[key] !== null && raw[key] !== false && raw[key] !== '') throw new Error('quote')
  return route
}

/** What the quote asks for each compute unit on Solana, and the caller pays. */
export const priorityFeeOf = ({ suggestedPriorityFee: fee = 0 }: Record<string, unknown>): number => {
  if (typeof fee !== 'number' || !Number.isInteger(fee) || fee < 0 || fee > 100_000) throw new Error('quote')
  return fee
}

export const extractRawNumberLexeme = (raw: string, key: string): string => {
  const lexeme = objectEntry(parseJsonNode(raw), key)?.rawNumber
  if (lexeme === undefined) throw new Error('number')
  return lexeme
}

interface ExactDecimal {
  readonly source: string
  readonly integer: bigint
  readonly scale: number
}

const parsePlainDecimal = (value: string): ExactDecimal => {
  if (!PLAIN_DECIMAL.test(value)) throw new Error('decimal')
  const separator = value.indexOf('.')
  const integerPart = separator === -1 ? value : value.slice(0, separator)
  const fractionalPart = separator === -1 ? '' : value.slice(separator + 1)
  const integer = BigInt(integerPart)
  const keptFraction = fractionalPart.slice(0, 6).padEnd(6, '0')
  const result = integer * 1_000_000n + BigInt(keptFraction || '0')
  if (result <= 0n || result > UINT64_MAX) throw new Error('decimal')
  return { source: value, integer: result, scale: fractionalPart.length }
}

const binary64RoundedDecimalUnits = (value: string): bigint => {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0 || number === 0) throw new Error('decimal')
  const bits = new DataView(new ArrayBuffer(8))
  bits.setFloat64(0, number, false)
  const high = BigInt(bits.getUint32(0, false))
  const low = BigInt(bits.getUint32(4, false))
  const encoded = (high << 32n) | low
  const exponent = Number((encoded >> 52n) & 0x7ffn)
  const fraction = encoded & ((1n << 52n) - 1n)
  const mantissa = exponent === 0 ? fraction : (1n << 52n) | fraction
  const binaryExponent = exponent === 0 ? -1074 : exponent - 1023 - 52
  let numerator = mantissa * 10_000_000n
  let denominator = 1n
  if (binaryExponent >= 0) numerator <<= BigInt(binaryExponent)
  else denominator <<= BigInt(-binaryExponent)
  let rounded = numerator / denominator
  const remainder = numerator % denominator
  if (remainder * 2n >= denominator) rounded += 1n
  const result = rounded / 10n
  if (result <= 0n || result > UINT64_MAX) throw new Error('decimal')
  return result
}

export const exactIntermediateAmount = (
  raw: string,
  direct: boolean,
  amountIn: string,
): string => {
  const decimal = parsePlainDecimal(raw)
  const exact = decimal.integer
  if (direct) {
    if (exact !== uint64(amountIn, true)) throw new Error('decimal')
    return exact.toString()
  }
  // The provider's own code rounds at the seventh decimal and then cuts it off, which gives one
  // unit more for 5 % of all numbers. The order asks for the lower of the two.
  const rounded = binary64RoundedDecimalUnits(raw)
  if (rounded !== exact && rounded !== exact + 1n) throw new Error('decimal')
  return exact.toString()
}

export const validateDestinationMinimumCompatibility = (raw: string, canonical: string): void => {
  const units = uint64(canonical, true)
  const lexeme = extractRawNumberLexeme(raw, 'minAmountOut')
  if (parsePlainDecimal(lexeme).integer !== units || binary64RoundedDecimalUnits(lexeme) !== units) {
    throw new Error('destination minimum')
  }
}

export const rawUint64 = (raw: Record<string, unknown>, key: string, required = true): bigint => {
  const value = raw[key]
  if (value === undefined && !required) return 0n
  return uint64(value, false)
}

export const rawAddressEquals = (value: unknown, expected: string): boolean =>
  typeof value === 'string' && (EVM_ADDRESS.test(expected)
    ? value.toLowerCase() === expected.toLowerCase()
    : value === expected)
