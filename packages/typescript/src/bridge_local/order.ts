// The bytes and the hash of an order, and the hashes that bind a plan to it.

import { BridgeError } from '../bridge/errors'
import { SOLANA_CHAIN_ID } from '../bridge/request'
import type { BridgeCapability, MayanSwiftV2Quote } from '../bridge/types'
import { UINT64_MAX } from '../shared/encoding'
import { stableJson } from '../shared/values'
import { nativeAddressBytes, uint64 } from './address'
import {
  concatBytes,
  hexToBytes,
  keccakHex,
  parseJsonObject,
  sha256Hex,
} from './encoding'
import { Refusal } from './refusal'
import {
  exactIntermediateAmount,
  extractRawNumberLexeme,
  rawUint64,
  sourceIsUsdc,
  validateDestinationMinimumCompatibility,
} from './route'
import { MAX_ORDER_SECONDS, REFUND_FEE_ALLOWANCE, type MayanSwiftV2LocalSourceSwapPlan } from './types'

/** An order locks the tokens until its deadline, when nobody fills it. */
export const checkDeadline = (quote: MayanSwiftV2Quote, minimumQuoteValiditySeconds: number): void => {
  const left = Number(uint64(quote.deadline, true)) - Math.floor(Date.now() / 1000)
  if (left < minimumQuoteValiditySeconds) throw new BridgeError('BRIDGE_QUOTE_EXPIRED')
  if (left > MAX_ORDER_SECONDS) throw new Refusal('deadline-too-far')
}

/**
 * A refund takes these fees out of the order. Beside 10 USDC, they may take no larger share of it
 * than the caller agreed to lose when the order is filled.
 */
const checkRefundFees = (quote: MayanSwiftV2Quote, minimumIntermediateAmount: string, fees: bigint): void => {
  const amountIn = uint64(quote.amountIn, true)
  const minimumOut = uint64(quote.minimumAmountOut, true)
  const agreed = amountIn > minimumOut ? amountIn - minimumOut : 0n
  if ((fees - REFUND_FEE_ALLOWANCE) * amountIn > uint64(minimumIntermediateAmount, true) * agreed) throw new Refusal('refund-fees-too-high')
}

export const parseSourceQuote = (
  quote: MayanSwiftV2Quote,
  route: BridgeCapability,
): { readonly raw: Record<string, unknown>; readonly minimumIntermediateAmount: string; readonly mode: 2 | 3; readonly cancelFee: bigint; readonly refundFee: bigint; readonly submitFee: bigint } => {
  const raw = parseJsonObject(quote.rawSignedQuoteJson)
  const minimumLexeme = extractRawNumberLexeme(quote.rawSignedQuoteJson, 'minMiddleAmount')
  const modeValue = raw.swiftAuctionMode
  if (modeValue !== 2 && modeValue !== 3) throw new Error('mode')
  const mode = (modeValue === 2 || modeValue === 3 ? modeValue : sourceIsUsdc(route) ? 3 : 2) as 2 | 3
  if (mode !== (sourceIsUsdc(route) ? 3 : 2)) throw new Error('mode')
  if (mode === 3 && (raw.expectedAmountOutBaseUnits !== raw.minAmountOutBaseUnits || raw.minAmountOutBaseUnits !== raw.minReceivedBaseUnits)) throw new Error('guaranteed output')
  const minimumIntermediateAmount = exactIntermediateAmount(minimumLexeme, sourceIsUsdc(route), quote.amountIn)
  if (quote.sourceSwap.providerMinimumAmount !== minimumLexeme) throw new Error('provider minimum')
  if (!sourceIsUsdc(route)) {
    const numeric = Number(minimumLexeme)
    if (!Number.isFinite(numeric) || numeric <= 0) throw new Error('number')
  }
  const cancelFee = rawUint64(raw, 'cancelRelayerFee64')
  const refundFee = rawUint64(raw, 'refundRelayerFee64')
  const submitFee = rawUint64(raw, 'submitRelayerFee64')
  // The wallet submits its own order, and the Swift program on Solana then allows no fee for it.
  if (route.sourceChainId === SOLANA_CHAIN_ID && submitFee !== 0n) throw new Error('submit fee')
  validateDestinationMinimumCompatibility(quote.rawSignedQuoteJson, quote.minimumAmountOut)
  checkRefundFees(quote, minimumIntermediateAmount, cancelFee + refundFee)
  return { raw, minimumIntermediateAmount, mode, cancelFee, refundFee, submitFee }
}

export const swiftRandom = (quoteId: string, orderNonce: string): Uint8Array =>
  concatBytes(hexToBytes(quoteId), hexToBytes(orderNonce))

const writeUint16Be = (value: number): Uint8Array => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff) throw new Error('uint16')
  return Uint8Array.from([(value >>> 8) & 0xff, value & 0xff])
}

const writeUint64Be = (value: bigint): Uint8Array => {
  if (value < 0n || value > UINT64_MAX) throw new Error('uint64')
  const result = new Uint8Array(8)
  let current = value
  for (let index = 7; index >= 0; index -= 1) {
    result[index] = Number(current & 0xffn)
    current >>= 8n
  }
  return result
}

export const writeUint64Le = (value: bigint): Uint8Array => {
  const result = writeUint64Be(value)
  return Uint8Array.from([...result].reverse())
}

export const writeUint16Le = (value: number): Uint8Array => {
  const result = writeUint16Be(value)
  return Uint8Array.from([result[1], result[0]])
}

export const zero32 = (): Uint8Array => new Uint8Array(32)

const orderPreimage = (
  quote: MayanSwiftV2Quote,
  route: BridgeCapability,
  swapperAddress: string,
  destinationAddress: string,
  orderNonce: string,
  minimumIntermediateAmount: string,
  cancelFee: bigint,
  refundFee: bigint,
  mode: number,
): Uint8Array => {
  const destinationMinimum = uint64(quote.minimumAmountOut, true)
  const parts = [
    Uint8Array.from([1]),
    nativeAddressBytes(swapperAddress, route.sourceChainId),
    writeUint16Be(route.sourceWormholeChainId),
    nativeAddressBytes(route.sourceUsdcAddress, route.sourceChainId),
    nativeAddressBytes(destinationAddress, route.destinationChainId),
    writeUint16Be(route.destinationWormholeChainId),
    nativeAddressBytes(route.destinationTokenAddress, route.destinationChainId),
    writeUint64Be(destinationMinimum),
    writeUint64Be(0n),
    writeUint64Be(cancelFee),
    writeUint64Be(refundFee),
    writeUint64Be(uint64(quote.deadline, true)),
    zero32(),
    Uint8Array.from([0, 0, mode]),
    swiftRandom(quote.quoteId, orderNonce),
    zero32(),
  ] as const
  const result = concatBytes(...parts)
  if (result.length !== 272) throw new Error('order preimage')
  void minimumIntermediateAmount
  return result
}

export const hashOrder = (
  quote: MayanSwiftV2Quote,
  route: BridgeCapability,
  swapperAddress: string,
  destinationAddress: string,
  orderNonce: string,
  minimumIntermediateAmount: string,
  cancelFee: bigint,
  refundFee: bigint,
  mode: number,
): string => `0x${keccakHex(orderPreimage(quote, route, swapperAddress, destinationAddress, orderNonce, minimumIntermediateAmount, cancelFee, refundFee, mode))}`

export const quoteBindingHash = (
  route: BridgeCapability,
  quote: MayanSwiftV2Quote,
  rawQuoteSha256: string,
  orderNonce: string,
  swapperAddress: string,
  destinationAddress: string,
): string => sha256Hex(stableJson({
  capabilityId: route.bridgeCapabilityId,
  destinationAddress,
  destinationChainId: route.destinationChainId,
  destinationTokenDeploymentId: route.destinationTokenDeploymentId,
  orderNonce,
  quoteId: quote.quoteId,
  rawQuoteSha256,
  sourceChainId: route.sourceChainId,
  sourceTokenDeploymentId: route.sourceTokenDeploymentId,
  swapperAddress,
}))

const sourceSwapHashProjection = (sourceSwap: MayanSwiftV2LocalSourceSwapPlan): unknown => {
  if (sourceSwap.kind === 'none') return sourceSwap
  if (sourceSwap.kind === 'evm-router') {
    const { rawProviderSourceSwapJson: _raw, ...value } = sourceSwap
    return value
  }
  const { rawProviderSourceSwapJson: _raw, ...value } = sourceSwap
  return value
}

export const planHash = (binding: string, sourceSwap: MayanSwiftV2LocalSourceSwapPlan): string =>
  sha256Hex(stableJson({ quoteBindingHash: binding, sourceSwap: sourceSwapHashProjection(sourceSwap) }))
