// Encodes the Ethereum call that creates an order.

import type { BridgeCapability, MayanSwiftV2Quote } from '../bridge/types'
import { nativeAddressBytes, uint64, wordAddress } from './address'
import {
  bytesToHex,
  concatBytes,
  encodeAbiBytes,
  encodeAbiWithDynamics,
  hexToBytes,
  wordBytes32,
  wordUint,
} from './encoding'
import { swiftRandom, zero32 } from './order'
import type { MayanSwiftV2SourceSwapPlan } from './types'

export const buildEvmOrderCall = (
  quote: MayanSwiftV2Quote,
  route: BridgeCapability,
  plan: MayanSwiftV2SourceSwapPlan,
  swapperAddress: string,
  destinationAddress: string,
  minimumIntermediateAmount: string,
  cancelFee: bigint,
  refundFee: bigint,
  mode: number,
  orderNonce: string,
): string => {
  const orderWords = [
    wordUint(1n),
    wordBytes32(nativeAddressBytes(swapperAddress, route.sourceChainId)),
    wordBytes32(nativeAddressBytes(destinationAddress, route.destinationChainId)),
    wordUint(BigInt(route.destinationWormholeChainId)),
    wordBytes32(zero32()),
    wordBytes32(nativeAddressBytes(route.destinationTokenAddress, route.destinationChainId)),
    wordUint(uint64(quote.minimumAmountOut, true)),
    wordUint(0n),
    wordUint(cancelFee),
    wordUint(refundFee),
    wordUint(uint64(quote.deadline, true)),
    wordUint(0n),
    wordUint(BigInt(mode)),
    wordBytes32(swiftRandom(quote.quoteId, orderNonce)),
  ]
  const swiftCallData = `0xa3a30834${bytesToHex(encodeAbiWithDynamics([
    wordAddress(route.sourceUsdcAddress),
    wordUint(uint64(quote.amountIn, true)),
    ...orderWords,
  ], [new Uint8Array()]))}`
  if (plan.sourceSwap.kind === 'none') {
    return `0xe4269fc4${bytesToHex(encodeAbiWithDynamics([
      wordAddress(route.sourceUsdcAddress),
      wordUint(uint64(quote.amountIn, true)),
      ...[wordUint(0n), wordUint(0n), wordUint(0n), wordBytes32(zero32()), wordBytes32(zero32())],
      wordAddress(route.swiftContract),
    ], [hexToBytes(swiftCallData)]))}`
  }
  if (plan.sourceSwap.kind !== 'evm-router') throw new Error('plan')
  const routerData = hexToBytes(plan.sourceSwap.calldata)
  const routerOffset = 13 * 32
  const swiftOffset = routerOffset + 32 + Math.ceil(routerData.length / 32) * 32
  const head = [
    wordAddress(route.sourceTokenAddress),
    wordUint(uint64(quote.amountIn, true)),
    wordUint(0n), wordUint(0n), wordUint(0n), wordBytes32(zero32()), wordBytes32(zero32()),
    wordAddress(plan.sourceSwap.routerAddress),
    wordUint(BigInt(routerOffset)),
    wordAddress(route.sourceUsdcAddress),
    wordUint(uint64(minimumIntermediateAmount, true)),
    wordAddress(route.swiftContract),
    wordUint(BigInt(swiftOffset)),
  ]
  return `0x30dedc57${bytesToHex(concatBytes(
    ...head,
    encodeAbiBytes(routerData),
    encodeAbiBytes(hexToBytes(swiftCallData)),
  ))}`
}
