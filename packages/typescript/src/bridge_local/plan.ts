// Makes a source swap plan, and checks a plan that a caller passes back.

import type { BridgeErrorCode } from '../bridge/errors'
import {
  ETHEREUM_CHAIN_ID,
  SOLANA_CHAIN_ID,
  SOLANA_SWIFT_PROGRAM,
} from '../bridge/request'
import type {
  BridgeCapability,
  BridgeRequestOptions,
  MayanSwiftV2Quote,
} from '../bridge/types'
import { HEX_BYTES } from '../shared/encoding'
import { isRecord, stableJson } from '../shared/values'
import {
  associatedTokenAddress,
  canonicalSolanaAddress,
  findProgramAddress,
  normalizeEvmAddress,
} from './address'
import { cloneJson, hexToBytes, parseJsonObject, sha256Hex } from './encoding'
import {
  checkDeadline,
  hashOrder,
  parseSourceQuote,
  planHash,
  quoteBindingHash,
  writeUint16Le,
} from './order'
import { stepError } from './refusal'
import {
  extractRawNumberLexeme,
  sourceIsUsdc,
  validateLocalRoute,
} from './route'
import { endpointUrl, fetchSourceSwap, sourceSwapUrl } from './source_swap'
import {
  instructionFromRaw,
  validateAtaSetup,
  validateComputeInstructions,
  validateJupiterInstruction,
} from './source_swap_check'
import {
  ETHEREUM_FORWARDER_PROVIDER,
  MAX_LOOKUP_TABLES,
  MAX_ROUTER_CALLDATA_BYTES,
  MAYAN_ORACLE_SDK_VERSION,
  NONCE,
  type MayanSwiftV2LocalBuildRequest,
  type MayanSwiftV2LocalContext,
  type MayanSwiftV2LocalRuntimeConfig,
  type MayanSwiftV2LocalSourceSwapPlan,
  type MayanSwiftV2SourceSwapPlan,
} from './types'

const validateSourceSwapEnvelope = (
  quote: MayanSwiftV2Quote,
  route: BridgeCapability,
  raw: Record<string, unknown>,
  stateAddress: string,
  stateTokenAccount: string,
  swapperAddress: string,
  minimumIntermediateAmount: string,
): MayanSwiftV2LocalSourceSwapPlan => {
  const direct = sourceIsUsdc(route)
  if (direct) throw new Error('direct source swap')
  if (route.sourceChainId === ETHEREUM_CHAIN_ID) {
    if (Object.keys(raw).sort().join(',') !== 'swapRouterAddress,swapRouterCalldata') throw new Error('source swap')
    const routerAddress = normalizeEvmAddress(raw.swapRouterAddress)
    if (quote.sourceSwap.routerAddress !== routerAddress || quote.sourceSwap.routerKind !== 'provider-selected-evm') throw new Error('source swap')
    // A token as the router could take what the wallet once allowed the forwarder to spend.
    if (routerAddress === route.sourceTokenAddress || routerAddress === route.sourceUsdcAddress) throw new Error('source swap')
    if (typeof raw.swapRouterCalldata !== 'string' || !HEX_BYTES.test(raw.swapRouterCalldata)) throw new Error('source swap')
    const calldataBytes = hexToBytes(raw.swapRouterCalldata).length
    if (calldataBytes < 4 || calldataBytes > MAX_ROUTER_CALLDATA_BYTES) throw new Error('source swap')
    return {
      kind: 'evm-router',
      routerAddress,
      calldata: raw.swapRouterCalldata.toLowerCase(),
      rawResponseSha256: '',
      rawProviderSourceSwapJson: '',
    }
  }
  if (Object.hasOwn(raw, 'tokenLedgerInstruction') && raw.tokenLedgerInstruction !== null) throw new Error('source swap')
  if (!Array.isArray(raw.computeBudgetInstructions) || !Array.isArray(raw.setupInstructions) || raw.swapInstruction === undefined || raw.swapInstruction === null) throw new Error('source swap')
  if (raw.cleanupInstruction !== null && raw.cleanupInstruction !== undefined) throw new Error('source swap')
  if (!Array.isArray(raw.otherInstructions) || raw.otherInstructions.length !== 0) throw new Error('source swap')
  if (raw.simulationError !== null && raw.simulationError !== undefined) throw new Error('source swap')
  if (raw.separateSwapTx !== undefined && raw.separateSwapTx !== false && raw.separateSwapTx !== null) throw new Error('source swap')
  if (raw.jito !== undefined && raw.jito !== false && raw.jito !== null) throw new Error('source swap')
  const compute = raw.computeBudgetInstructions.map(instructionFromRaw)
  const setup = raw.setupInstructions.map(instructionFromRaw)
  const swap = instructionFromRaw(raw.swapInstruction)
  validateComputeInstructions(compute)
  validateAtaSetup(setup, swapperAddress, stateAddress, route.sourceUsdcAddress)
  validateJupiterInstruction(swap, route, quote, stateTokenAccount, swapperAddress, minimumIntermediateAmount)
  const providerAlts = raw.addressLookupTableAddresses
  if (!Array.isArray(providerAlts) || providerAlts.length > MAX_LOOKUP_TABLES || providerAlts.some((address) => {
    try { canonicalSolanaAddress(address); return false } catch { return true }
  })) throw new Error('source swap')
  const addressLookupTableAddresses = providerAlts as string[]
  if (raw.prioritizationFeeLamports !== undefined && (typeof raw.prioritizationFeeLamports !== 'number' || !Number.isSafeInteger(raw.prioritizationFeeLamports) || raw.prioritizationFeeLamports < 0)) throw new Error('source swap')
  if (raw.computeUnitLimit !== undefined && (typeof raw.computeUnitLimit !== 'number' || !Number.isSafeInteger(raw.computeUnitLimit) || raw.computeUnitLimit < 0 || raw.computeUnitLimit > 1_400_000)) throw new Error('source swap')
  return {
    kind: 'solana-jupiter-v6',
    instructions: [...compute, ...setup, swap],
    addressLookupTableAddresses,
    rawResponseSha256: '',
    rawProviderSourceSwapJson: '',
  }
}

/** Copies a request, so that a later change of the caller does not reach it. */
export const snapshotOf = <T>(
  request: T,
  runtime: MayanSwiftV2LocalRuntimeConfig,
  code: BridgeErrorCode,
): T => {
  try {
    const copy = cloneJson(request)
    if (isRecord(copy)) return copy
  } catch {
    // JSON cannot hold it.
  }
  return runtime.fail(code)
}

export const preparePlan = (
  context: MayanSwiftV2LocalContext,
  runtime: MayanSwiftV2LocalRuntimeConfig,
  options: BridgeRequestOptions | undefined,
): Promise<MayanSwiftV2SourceSwapPlan> => {
  const snapshot = snapshotOf(context, runtime, 'BRIDGE_LOCAL_PLAN_INVALID')
  return (async () => {
    const context = {
      ...snapshot,
      quote: runtime.validateQuote(snapshot.quote, 'BRIDGE_LOCAL_PLAN_INVALID'),
    }
    let route: BridgeCapability
    let rawQuote: ReturnType<typeof parseSourceQuote>
    let swapperAddress: string
    let destinationAddress: string
    let orderNonce: string
    try {
      const keys = Object.keys(context).sort().join(',')
      if (keys !== 'destinationAddress,orderNonce,quote,swapperAddress') throw new Error('context')
      route = validateLocalRoute(context.quote)
      rawQuote = parseSourceQuote(context.quote, route)
      swapperAddress = route.sourceChainId === ETHEREUM_CHAIN_ID ? normalizeEvmAddress(context.swapperAddress) : canonicalSolanaAddress(context.swapperAddress)
      destinationAddress = route.destinationChainId === ETHEREUM_CHAIN_ID ? normalizeEvmAddress(context.destinationAddress) : canonicalSolanaAddress(context.destinationAddress)
      orderNonce = context.orderNonce
      if (typeof orderNonce !== 'string' || !NONCE.test(orderNonce)) throw new Error('nonce')
      checkDeadline(context.quote, runtime.minimumQuoteValiditySeconds)
    } catch (error) {
      throw stepError(error, 'BRIDGE_LOCAL_PLAN_INVALID')
    }
    const rawQuoteSha256 = sha256Hex(context.quote.rawSignedQuoteJson)
    const orderHash = hashOrder(context.quote, route, swapperAddress, destinationAddress, orderNonce, rawQuote.minimumIntermediateAmount, rawQuote.cancelFee, rawQuote.refundFee, rawQuote.mode)
    const binding = quoteBindingHash(route, context.quote, rawQuoteSha256, orderNonce, swapperAddress, destinationAddress)
    let sourceSwap: MayanSwiftV2LocalSourceSwapPlan
    if (sourceIsUsdc(route)) {
      sourceSwap = { kind: 'none' }
    } else {
      try {
        const endpoint = endpointUrl(runtime.localBuild?.sourceSwapEndpoint)
        const sourceChain = route.sourceChainId === ETHEREUM_CHAIN_ID ? 'evm' : 'solana'
        let url: URL
        if (sourceChain === 'evm') {
          url = sourceSwapUrl(endpoint, sourceChain, [
            ['forwarderAddress', ETHEREUM_FORWARDER_PROVIDER],
            ['slippageBps', context.quote.slippageBps],
            ['fromToken', String((rawQuote.raw.fromToken as Record<string, unknown>).contract)],
            ['middleToken', route.sourceUsdcAddress],
            ['chainName', route.sourceProviderChainName],
            ['amountIn64', context.quote.amountIn],
            ['sdkVersion', MAYAN_ORACLE_SDK_VERSION],
          ])
        } else {
          const state = findProgramAddress([
            new TextEncoder().encode('STATE_SOURCE'),
            hexToBytes(orderHash),
            writeUint16Le(2),
          ], SOLANA_SWIFT_PROGRAM)
          const sourceMinimum = extractRawNumberLexeme(context.quote.rawSignedQuoteJson, 'minMiddleAmount')
          url = sourceSwapUrl(endpoint, sourceChain, [
            ['minMiddleAmount', Number(sourceMinimum)],
            ['middleToken', route.sourceUsdcAddress],
            ['userWallet', swapperAddress],
            ['slippageBps', context.quote.slippageBps],
            ['fromToken', route.sourceTokenAddress],
            ['amountIn64', context.quote.amountIn],
            ['depositMode', 'SWIFT'],
            ['fillMaxAccounts', false],
            ['chainName', route.sourceProviderChainName],
            ['userLedger', state.address],
            ['sdkVersion', MAYAN_ORACLE_SDK_VERSION],
          ])
        }
        const response = await fetchSourceSwap(runtime, url, options)
        const state = route.sourceChainId === SOLANA_CHAIN_ID
          ? findProgramAddress([new TextEncoder().encode('STATE_SOURCE'), hexToBytes(orderHash), writeUint16Le(2)], SOLANA_SWIFT_PROGRAM).address
          : ''
        const stateTokenAccount = route.sourceChainId === SOLANA_CHAIN_ID ? associatedTokenAddress(state, route.sourceUsdcAddress, true) : ''
        sourceSwap = validateSourceSwapEnvelope(context.quote, route, response.root, state, stateTokenAccount, swapperAddress, rawQuote.minimumIntermediateAmount)
        if (sourceSwap.kind === 'none') throw new Error('source swap')
        sourceSwap = {
          ...sourceSwap,
          rawResponseSha256: sha256Hex(response.text),
          rawProviderSourceSwapJson: response.text,
        }
      } catch (error) {
        throw stepError(error, 'BRIDGE_LOCAL_PLAN_INVALID')
      }
    }
    const plan: MayanSwiftV2SourceSwapPlan = {
      planKind: 'mayan-swift-v2-local-source-swap',
      providerId: 'mayan-swift-v2',
      capabilityId: route.bridgeCapabilityId,
      sourceChainId: route.sourceChainId,
      destinationChainId: route.destinationChainId,
      sourceTokenDeploymentId: route.sourceTokenDeploymentId,
      destinationTokenDeploymentId: route.destinationTokenDeploymentId,
      quoteId: context.quote.quoteId,
      rawQuoteSha256,
      orderNonce,
      swapperAddress,
      destinationAddress,
      orderHash,
      quoteBindingHash: binding,
      minimumIntermediateAmount: rawQuote.minimumIntermediateAmount,
      sourceSwap,
      planHash: planHash(binding, sourceSwap),
    }
    return plan
  })()
}

const exactKeys = (value: unknown, expected: readonly string[]): boolean => {
  if (!isRecord(value)) return false
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index])
}

export const validatePlan = (
  request: MayanSwiftV2LocalBuildRequest,
  route: BridgeCapability,
  rawQuote: ReturnType<typeof parseSourceQuote>,
  plan: MayanSwiftV2SourceSwapPlan,
  rawQuoteSha256: string,
  orderHash: string,
  binding: string,
  swapperAddress: string,
  destinationAddress: string,
): MayanSwiftV2SourceSwapPlan => {
  if (!exactKeys(plan, [
    'planKind', 'providerId', 'capabilityId', 'sourceChainId', 'destinationChainId',
    'sourceTokenDeploymentId', 'destinationTokenDeploymentId', 'quoteId', 'rawQuoteSha256',
    'orderNonce', 'swapperAddress', 'destinationAddress', 'orderHash', 'quoteBindingHash',
    'minimumIntermediateAmount', 'sourceSwap', 'planHash',
  ])) throw new Error('plan')
  if (
    plan.planKind !== 'mayan-swift-v2-local-source-swap' || plan.providerId !== 'mayan-swift-v2' ||
    plan.capabilityId !== route.bridgeCapabilityId || plan.sourceChainId !== route.sourceChainId ||
    plan.destinationChainId !== route.destinationChainId || plan.sourceTokenDeploymentId !== route.sourceTokenDeploymentId ||
    plan.destinationTokenDeploymentId !== route.destinationTokenDeploymentId || plan.quoteId !== request.quote.quoteId ||
    plan.rawQuoteSha256 !== rawQuoteSha256 || plan.orderNonce !== request.orderNonce ||
    plan.swapperAddress !== swapperAddress || plan.destinationAddress !== destinationAddress ||
    plan.orderHash !== orderHash || plan.quoteBindingHash !== binding ||
    plan.minimumIntermediateAmount !== rawQuote.minimumIntermediateAmount
  ) throw new Error('plan')
  let normalizedSwap: MayanSwiftV2LocalSourceSwapPlan
  if (sourceIsUsdc(route)) {
    if (!exactKeys(plan.sourceSwap, ['kind']) || plan.sourceSwap.kind !== 'none') throw new Error('plan')
    normalizedSwap = { kind: 'none' }
  } else {
    const state = route.sourceChainId === SOLANA_CHAIN_ID
      ? findProgramAddress([new TextEncoder().encode('STATE_SOURCE'), hexToBytes(orderHash), writeUint16Le(2)], SOLANA_SWIFT_PROGRAM).address
      : ''
    const stateTokenAccount = route.sourceChainId === SOLANA_CHAIN_ID ? associatedTokenAddress(state, route.sourceUsdcAddress, true) : ''
    if (plan.sourceSwap.kind === 'none') throw new Error('plan')
    const sourceRaw = parseJsonObject(plan.sourceSwap.rawProviderSourceSwapJson)
    if (plan.sourceSwap.rawResponseSha256 !== sha256Hex(plan.sourceSwap.rawProviderSourceSwapJson)) throw new Error('plan')
    const expected = validateSourceSwapEnvelope(request.quote, route, sourceRaw, state, stateTokenAccount, swapperAddress, rawQuote.minimumIntermediateAmount)
    if (stableJson(expected) !== stableJson({ ...plan.sourceSwap, rawResponseSha256: '', rawProviderSourceSwapJson: '' })) throw new Error('plan')
    normalizedSwap = plan.sourceSwap
  }
  if (plan.planHash !== planHash(binding, normalizedSwap)) throw new Error('plan')
  return plan
}

/** Whom a build relies on. `withPrice` says that it was compared with a price. */
export const localBuildDependencies = (route: BridgeCapability, withPrice: boolean): readonly string[] => {
  const fromEthereum = route.sourceChainId === ETHEREUM_CHAIN_ID
  return [
    ...route.dependencies.filter((dependency) => dependency !== 'mayan-hosted-transaction-builder'),
    fromEthereum ? 'configured-ethereum-rpc' : 'configured-solana-rpc',
    ...(withPrice ? [fromEthereum ? 'chainlink-eur-usd-price' : 'pyth-eurc-usd-price'] : []),
    ...(fromEthereum || sourceIsUsdc(route) ? [] : ['lighthouse-assertions']),
  ]
}
