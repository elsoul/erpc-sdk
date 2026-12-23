// Builds the unsigned transaction without the hosted builder.

import type {
  BridgeRequestOptions,
  MayanSwiftV2Quote,
  MayanSwiftV2UnsignedTransaction,
} from '../bridge/types'
import {
  associatedTokenAddress,
  canonicalSolanaAddress,
  findProgramAddress,
  isOnCurveZip215,
  normalizeEvmAddress,
  uint64,
} from './address'
import { cloneJson, hexToBytes, sha256Hex } from './encoding'
import { fetchSourceRpc } from './evidence'
import { buildEvmOrderCall } from './evm_order'
import { hashOrder, parseSourceQuote, quoteBindingHash, writeUint16Le } from './order'
import { localBuildDependencies, preparePlan, validatePlan } from './plan'
import {
  sourceIsUsdc,
  validateDestinationMinimumCompatibility,
  validateLocalRoute,
} from './route'
import {
  compileSolanaV0,
  makeAtaInstruction,
  makeComputeUnitPriceInstruction,
  makeSplTransferInstruction,
  makeSwiftInitInstruction,
  wrapInCpiProxy,
} from './solana_message'
import {
  ETHEREUM_CHAIN_ID,
  ETHEREUM_FORWARDER,
  MAYAN_REFERENCE_COMMIT,
  NONCE,
  SOLANA_CHAIN_ID,
  SOLANA_COMPUTE_BUDGET_PROGRAM,
  SOLANA_JUPITER_V6,
  SOLANA_SWIFT_PROGRAM,
  type LocalCapability,
  type MayanSwiftV2LocalBuild,
  type MayanSwiftV2LocalBuildRequest,
  type MayanSwiftV2LocalContext,
  type MayanSwiftV2LocalRuntimeConfig,
  type MayanSwiftV2LocalSourceSwapInstruction,
  type MayanSwiftV2SourceSwapPlan,
} from './types'

const buildSolanaInstructions = (
  quote: MayanSwiftV2Quote,
  route: LocalCapability,
  plan: MayanSwiftV2SourceSwapPlan,
  swapperAddress: string,
  destinationAddress: string,
  minimumIntermediateAmount: string,
  cancelFee: bigint,
  refundFee: bigint,
  submitFee: bigint,
  mode: number,
  orderNonce: string,
  raw: Record<string, unknown>,
): readonly MayanSwiftV2LocalSourceSwapInstruction[] => {
  const state = findProgramAddress([
    new TextEncoder().encode('STATE_SOURCE'),
    hexToBytes(hashOrder(quote, route, swapperAddress, destinationAddress, orderNonce, minimumIntermediateAmount, cancelFee, refundFee, mode)),
    writeUint16Le(2),
  ], SOLANA_SWIFT_PROGRAM).address
  const stateTokenAccount = associatedTokenAddress(state, route.sourceUsdcAddress, true)
  const init = makeSwiftInitInstruction(
    quote,
    route,
    swapperAddress,
    destinationAddress,
    state,
    stateTokenAccount,
    minimumIntermediateAmount,
    cancelFee,
    refundFee,
    submitFee,
    mode,
    orderNonce,
  )
  if (sourceIsUsdc(route)) {
    const instructions: MayanSwiftV2LocalSourceSwapInstruction[] = []
    const suggestedPriorityFee = raw.suggestedPriorityFee
    if (typeof suggestedPriorityFee === 'number' && Number.isSafeInteger(suggestedPriorityFee) && suggestedPriorityFee > 0) {
      if (suggestedPriorityFee > 100_000) throw new Error('compute')
      instructions.push(makeComputeUnitPriceInstruction(BigInt(suggestedPriorityFee)))
    }
    instructions.push(wrapInCpiProxy(makeAtaInstruction(swapperAddress, state, route.sourceUsdcAddress, true)))
    instructions.push(wrapInCpiProxy(makeSplTransferInstruction(
      associatedTokenAddress(swapperAddress, route.sourceUsdcAddress, false),
      stateTokenAccount,
      swapperAddress,
      uint64(quote.amountIn, true),
    )))
    instructions.push(wrapInCpiProxy(init))
    return instructions
  }
  if (plan.sourceSwap.kind !== 'solana-jupiter-v6') throw new Error('plan')
  const computeCount = plan.sourceSwap.instructions.filter((instruction) => instruction.programId === SOLANA_COMPUTE_BUDGET_PROGRAM).length
  const compute = plan.sourceSwap.instructions.slice(0, computeCount)
  const remainder = plan.sourceSwap.instructions.slice(computeCount)
  const swapIndex = remainder.findIndex((instruction) => instruction.programId === SOLANA_JUPITER_V6)
  if (swapIndex < 1) throw new Error('source swap')
  const setup = remainder.slice(0, swapIndex)
  const swap = remainder[swapIndex]
  if (!swap || remainder.slice(swapIndex + 1).length !== 0) throw new Error('source swap')
  return [
    ...compute,
    ...setup.map(wrapInCpiProxy),
    swap,
    wrapInCpiProxy(init),
  ]
}

const buildLocalPlan = (
  context: MayanSwiftV2LocalBuildRequest,
  runtime: MayanSwiftV2LocalRuntimeConfig,
  options: BridgeRequestOptions | undefined,
): Promise<MayanSwiftV2LocalBuild> => {
  const snapshot = cloneJson(context)
  return (async () => {
  const context = {
    ...snapshot,
    quote: runtime.validateQuote(snapshot.quote, 'BRIDGE_LOCAL_BUILD_INVALID'),
  }
  let route: LocalCapability
  let rawQuote: ReturnType<typeof parseSourceQuote>
  let swapperAddress: string
  let destinationAddress: string
  try {
    if (context === null || typeof context !== 'object' || Array.isArray(context)) throw new Error('context')
    const keys = Object.keys(context as unknown as Record<string, unknown>).sort().join(',')
    if (keys !== 'destinationAddress,orderNonce,quote,sourceSwapPlan,swapperAddress') throw new Error('context')
    route = validateLocalRoute(context.quote)
    rawQuote = parseSourceQuote(context.quote, route)
    swapperAddress = route.sourceChainId === ETHEREUM_CHAIN_ID ? normalizeEvmAddress(context.swapperAddress) : canonicalSolanaAddress(context.swapperAddress)
    destinationAddress = route.destinationChainId === ETHEREUM_CHAIN_ID ? normalizeEvmAddress(context.destinationAddress) : canonicalSolanaAddress(context.destinationAddress)
    if (typeof context.orderNonce !== 'string' || !NONCE.test(context.orderNonce)) throw new Error('nonce')
    validateDestinationMinimumCompatibility(context.quote.rawSignedQuoteJson, context.quote.minimumAmountOut)
    if (Math.floor(Date.now() / 1000) + runtime.minimumQuoteValiditySeconds > Number(uint64(context.quote.deadline, true))) runtime.fail('BRIDGE_QUOTE_EXPIRED')
  } catch (error) {
    if (error instanceof Error && error.name === 'BridgeError') throw error
    runtime.fail('BRIDGE_LOCAL_BUILD_INVALID')
  }
  const rawQuoteSha256 = sha256Hex(context.quote.rawSignedQuoteJson)
  const orderHash = hashOrder(context.quote, route, swapperAddress, destinationAddress, context.orderNonce, rawQuote.minimumIntermediateAmount, rawQuote.cancelFee, rawQuote.refundFee, rawQuote.mode)
  const binding = quoteBindingHash(route, context.quote, rawQuoteSha256, context.orderNonce, swapperAddress, destinationAddress)
  try {
    const plan = validatePlan(context, route, rawQuote, context.sourceSwapPlan, rawQuoteSha256, orderHash, binding, swapperAddress, destinationAddress)
    const rpc = await fetchSourceRpc(route, plan, runtime, options)
    try {
      let transaction: MayanSwiftV2UnsignedTransaction
      if (route.sourceChainId === ETHEREUM_CHAIN_ID) {
        const data = buildEvmOrderCall(context.quote, route, plan, swapperAddress, destinationAddress, rawQuote.minimumIntermediateAmount, rawQuote.cancelFee, rawQuote.refundFee, rawQuote.mode, context.orderNonce)
        transaction = {
          kind: 'evm-unsigned-transaction',
          chainId: ETHEREUM_CHAIN_ID as 'eip155:1',
          from: swapperAddress,
          to: ETHEREUM_FORWARDER,
          data,
          value: '0',
        }
      } else {
        const instructions = buildSolanaInstructions(context.quote, route, plan, swapperAddress, destinationAddress, rawQuote.minimumIntermediateAmount, rawQuote.cancelFee, rawQuote.refundFee, rawQuote.submitFee, rawQuote.mode, context.orderNonce, rawQuote.raw)
        if (rpc.recentBlockhash === null) throw new Error('blockhash')
        const compiled = compileSolanaV0(swapperAddress, rpc.recentBlockhash, instructions, rpc.lookupTables)
        transaction = {
          kind: 'solana-v0-unsigned-transaction',
          chainId: SOLANA_CHAIN_ID,
          feePayer: swapperAddress,
          transactionBase64: compiled.transactionBase64,
        }
      }
      const allowance = route.sourceChainId === ETHEREUM_CHAIN_ID
        ? {
            tokenDeploymentId: route.sourceTokenDeploymentId,
            tokenAddress: route.sourceTokenAddress,
            owner: swapperAddress,
            spender: ETHEREUM_FORWARDER,
            requiredAmount: context.quote.amountIn,
          }
        : null
      return {
        buildKind: 'mayan-swift-v2-local-unsigned',
        providerId: 'mayan-swift-v2',
        capabilityId: route.bridgeCapabilityId,
        quote: cloneJson(context.quote),
        sourceChainId: route.sourceChainId,
        destinationChainId: route.destinationChainId,
        sourceSwapPlan: cloneJson(plan),
        transaction,
        allowance,
        construction: {
          mode: 'local',
          referenceCommit: MAYAN_REFERENCE_COMMIT,
          orderNonce: context.orderNonce,
          orderHash,
          minimumIntermediateAmount: rawQuote.minimumIntermediateAmount,
          effectiveDependencies: localBuildDependencies(route),
          sourceRpcEvidence: rpc.evidence,
        },
        validation: {
          level: 'local-structural',
          quoteSignatureLocallyVerified: false,
          planBindingLocallyVerified: true,
          transactionBytesLocallyConstructed: true,
          settlementLocallyVerified: false,
        },
      }
    } finally {
      rpc.erpc.close()
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'BridgeError') throw error
    runtime.fail('BRIDGE_LOCAL_BUILD_INVALID')
  }
})()
}

export const prepareSourceSwap = (
  context: MayanSwiftV2LocalContext,
  runtime: MayanSwiftV2LocalRuntimeConfig,
  options?: BridgeRequestOptions,
): Promise<MayanSwiftV2SourceSwapPlan> => preparePlan(context, runtime, options)

export const buildLocalUnsigned = (
  request: MayanSwiftV2LocalBuildRequest,
  runtime: MayanSwiftV2LocalRuntimeConfig,
  options?: BridgeRequestOptions,
): Promise<MayanSwiftV2LocalBuild> => buildLocalPlan(request, runtime, options)

export const __testIsOnCurveZip215 = (bytes: Uint8Array): boolean =>
  isOnCurveZip215(bytes)

export const __testFindProgramAddress = (
  seeds: readonly Uint8Array[],
  programId: string,
): { readonly address: string; readonly bump: number } =>
  findProgramAddress(seeds, programId)
