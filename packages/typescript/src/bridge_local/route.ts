// The route of a quote, and its decimal amounts read exactly.

import type { MayanSwiftV2Quote } from '../bridge/types'
import { BRIDGE_CAPABILITIES_JSON } from '../generated/bridge_capabilities'
import { getTokenDeployment, type TokenDeployment } from '../token_catalog'
import { uint64 } from './address'
import { hexToBytes, parseJsonObject } from './encoding'
import {
  ETHEREUM_CHAIN_ID,
  EVM_ADDRESS,
  HEX_BYTES,
  MAX_ROUTER_CALLDATA_BYTES,
  PLAIN_DECIMAL,
  SOLANA_CHAIN_ID,
  SOLANA_JUPITER_V6,
  UINT64_MAX,
  type LocalCapability,
} from './types'

const capabilities = /* @__PURE__ */ JSON.parse(BRIDGE_CAPABILITIES_JSON) as LocalCapability[]

const routeForQuote = (quote: MayanSwiftV2Quote): LocalCapability => {
  const route = capabilities.find((entry) =>
    entry.sourceChainId === quote.sourceChainId &&
    entry.destinationChainId === quote.destinationChainId &&
    entry.sourceTokenDeploymentId === quote.sourceTokenDeploymentId &&
    entry.destinationTokenDeploymentId === quote.destinationTokenDeploymentId)
  if (!route) throw new Error('route')
  return route
}

export const sourceIsUsdc = (route: LocalCapability): boolean =>
  route.bridgeCapabilityId.includes('-usdc-')

const providerStandard = (chainId: string): 'erc20' | 'spl' =>
  chainId === ETHEREUM_CHAIN_ID ? 'erc20' : 'spl'

const assertCatalogToken = (
  deploymentId: string,
  chainId: string,
  address: string,
  standard: string,
): TokenDeployment => {
  const token = getTokenDeployment(deploymentId)
  if (
    !token || token.chainId !== chainId || token.address === null ||
    token.standard !== standard || token.decimals !== 6 || token.status !== 'active' ||
    (chainId === ETHEREUM_CHAIN_ID
      ? token.address.toLowerCase() !== address.toLowerCase()
      : token.address !== address)
  ) throw new Error('token')
  return token
}

export const validateLocalRoute = (quote: MayanSwiftV2Quote): LocalCapability => {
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
  if (!sourceIsUsdc(route) && route.sourceChainId === ETHEREUM_CHAIN_ID) {
    if (
      raw.evmSwapRouterAddress !== undefined &&
      !rawAddressEquals(raw.evmSwapRouterAddress, quote.sourceSwap.routerAddress ?? '')
    ) throw new Error('quote')
    if (raw.evmSwapRouterCalldata !== undefined && (
      typeof raw.evmSwapRouterCalldata !== 'string' ||
      !HEX_BYTES.test(raw.evmSwapRouterCalldata) ||
      raw.evmSwapRouterCalldata === '0x' ||
      hexToBytes(raw.evmSwapRouterCalldata).length > MAX_ROUTER_CALLDATA_BYTES
    )) throw new Error('quote')
  }
  const mode = raw.swiftAuctionMode
  if (mode !== 2 && mode !== 3) throw new Error('quote')
  if (mode !== (sourceIsUsdc(route) ? 3 : 2)) throw new Error('quote')
  if (mode === 3 && (raw.expectedAmountOutBaseUnits !== raw.minAmountOutBaseUnits || raw.minAmountOutBaseUnits !== raw.minReceivedBaseUnits)) throw new Error('quote')
  const forbidden = ['customPayload', 'memoHex', 'referrer', 'referrerAddress', 'swiftRefundAddress', 'permit', 'approval', 'approvalBatch', 'separateSwapTx', 'jito', 'extraInstructions']
  for (const key of forbidden) if (Object.hasOwn(raw, key) && raw[key] !== null && raw[key] !== false && raw[key] !== '') throw new Error('quote')
  return route
}

export const extractRawNumberLexeme = (raw: string, key: string): string => {
  const expression = new RegExp(`"${key}"\\s*:\\s*([^,}\\s]+)`, 'gu')
  const matches = [...raw.matchAll(expression)]
  const match = matches[0]
  if (matches.length !== 1 || match === undefined || match[1] === undefined) throw new Error('number')
  return match[1]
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
  if (binary64RoundedDecimalUnits(raw) !== exact) throw new Error('decimal')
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
