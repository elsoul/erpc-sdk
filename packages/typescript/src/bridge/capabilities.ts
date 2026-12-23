// The directions the bridge supports, and the check that a request matches one.

import { BRIDGE_CAPABILITIES_JSON } from '../generated/bridge_capabilities'
import { deepFreeze, isRecord } from '../shared/values'
import { getTokenDeployment } from '../token_catalog'
import { fail } from './errors'
import {
  catalogTokenMatches,
  DEFAULT_BUILDER_ENDPOINT,
  DEFAULT_EXPLORER_ENDPOINT,
  DEPENDENCIES,
  DIRECT_USDC_DEPENDENCIES,
  ETHEREUM_CHAIN_ID,
  ETHEREUM_EURC_ADDRESS,
  ETHEREUM_EURC_DEPLOYMENT_ID,
  ETHEREUM_EURC_FORWARDER_SELECTOR,
  ETHEREUM_FORWARDER,
  ETHEREUM_NAME,
  ETHEREUM_PROVIDER_CHAIN_ID,
  ETHEREUM_SWIFT_CONTRACT,
  ETHEREUM_USDC_ADDRESS,
  ETHEREUM_USDC_DEPLOYMENT_ID,
  ETHEREUM_USDC_FORWARDER_SELECTOR,
  ETHEREUM_WORMHOLE_CHAIN_ID,
  MAYAN_USDC_MINT,
  normalizePositiveUint64,
  normalizeSlippage,
  requireRecord,
  requireString,
  SOLANA_CHAIN_ID,
  SOLANA_EURC_ADDRESS,
  SOLANA_EURC_DEPLOYMENT_ID,
  SOLANA_JUPITER_V6,
  SOLANA_NAME,
  SOLANA_PROVIDER_CHAIN_ID,
  SOLANA_SWIFT_PROGRAM,
  SOLANA_USDC_ADDRESS,
  SOLANA_USDC_DEPLOYMENT_ID,
  SOLANA_WORMHOLE_CHAIN_ID,
} from './request'
import type { BridgeCapability, MayanSwiftV2QuoteRequest } from './types'

const readCapabilities = (): readonly BridgeCapability[] => {
  const parsed = JSON.parse(BRIDGE_CAPABILITIES_JSON) as unknown
  return deepFreeze(
    (Array.isArray(parsed)
      ? parsed
      : isRecord(parsed) && Array.isArray(parsed.capabilities)
        ? parsed.capabilities
        : []) as BridgeCapability[],
  )
}
export const BRIDGE_CAPABILITIES = /* @__PURE__ */ readCapabilities()

export interface DirectionFacts {
  readonly asset: 'eurc' | 'usdc'
  readonly bridgeCapabilityId: string
  readonly sourceChainId: string
  readonly destinationChainId: string
  readonly sourceTokenDeploymentId: string
  readonly destinationTokenDeploymentId: string
  readonly sourceTokenAddress: string
  readonly destinationTokenAddress: string
  readonly sourceTokenStandard: string
  readonly destinationTokenStandard: string
  readonly sourceProviderChainId: number
  readonly destinationProviderChainId: number
  readonly sourceWormholeChainId: number
  readonly destinationWormholeChainId: number
  readonly sourceName: string
  readonly destinationName: string
  readonly sourceTokenName: 'EuroC' | 'USD Coin'
  readonly destinationTokenName: 'EuroC' | 'USD Coin'
  readonly sourceTokenMint: string
  readonly destinationTokenMint: string
  readonly sourceUsdcDeploymentId: string
  readonly sourceUsdcAddress: string
  readonly sourceUsdcStandard: string
  readonly swiftContract: string
  readonly forwarderAddress: string | null
  readonly forwarderFunctionSelector: string | null
}

export const directionFacts = (
  sourceChainId: string,
  destinationChainId: string,
  sourceTokenDeploymentId: string,
  destinationTokenDeploymentId: string,
): DirectionFacts => {
  if (sourceChainId === ETHEREUM_CHAIN_ID && destinationChainId === SOLANA_CHAIN_ID) {
    const isEurc =
      sourceTokenDeploymentId === ETHEREUM_EURC_DEPLOYMENT_ID &&
      destinationTokenDeploymentId === SOLANA_EURC_DEPLOYMENT_ID
    const isUsdc =
      sourceTokenDeploymentId === ETHEREUM_USDC_DEPLOYMENT_ID &&
      destinationTokenDeploymentId === SOLANA_USDC_DEPLOYMENT_ID
    if (!isEurc && !isUsdc) return fail('BRIDGE_UNSUPPORTED_ROUTE')
    return {
      sourceChainId,
      destinationChainId,
      asset: isEurc ? 'eurc' : 'usdc',
      bridgeCapabilityId: isEurc
        ? 'bridge-mayan-swift-v2-eurc-eth-sol'
        : 'bridge-mayan-swift-v2-usdc-eth-sol',
      sourceTokenDeploymentId,
      destinationTokenDeploymentId,
      sourceTokenAddress: isEurc ? ETHEREUM_EURC_ADDRESS : ETHEREUM_USDC_ADDRESS,
      destinationTokenAddress: isEurc ? SOLANA_EURC_ADDRESS : SOLANA_USDC_ADDRESS,
      sourceTokenStandard: 'erc20',
      destinationTokenStandard: 'spl-token',
      sourceProviderChainId: ETHEREUM_PROVIDER_CHAIN_ID,
      destinationProviderChainId: SOLANA_PROVIDER_CHAIN_ID,
      sourceWormholeChainId: ETHEREUM_WORMHOLE_CHAIN_ID,
      destinationWormholeChainId: SOLANA_WORMHOLE_CHAIN_ID,
      sourceName: ETHEREUM_NAME,
      destinationName: SOLANA_NAME,
      sourceTokenName: isEurc ? 'EuroC' : 'USD Coin',
      destinationTokenName: isEurc ? 'EuroC' : 'USD Coin',
      sourceTokenMint: isEurc ? '' : MAYAN_USDC_MINT,
      destinationTokenMint: isEurc ? SOLANA_EURC_ADDRESS : SOLANA_USDC_ADDRESS,
      sourceUsdcDeploymentId: ETHEREUM_USDC_DEPLOYMENT_ID,
      sourceUsdcAddress: ETHEREUM_USDC_ADDRESS,
      sourceUsdcStandard: 'erc20',
      swiftContract: ETHEREUM_SWIFT_CONTRACT,
      forwarderAddress: ETHEREUM_FORWARDER,
      forwarderFunctionSelector: isUsdc
        ? ETHEREUM_USDC_FORWARDER_SELECTOR
        : ETHEREUM_EURC_FORWARDER_SELECTOR,
    }
  }
  if (sourceChainId === SOLANA_CHAIN_ID && destinationChainId === ETHEREUM_CHAIN_ID) {
    const isEurc =
      sourceTokenDeploymentId === SOLANA_EURC_DEPLOYMENT_ID &&
      destinationTokenDeploymentId === ETHEREUM_EURC_DEPLOYMENT_ID
    const isUsdc =
      sourceTokenDeploymentId === SOLANA_USDC_DEPLOYMENT_ID &&
      destinationTokenDeploymentId === ETHEREUM_USDC_DEPLOYMENT_ID
    if (!isEurc && !isUsdc) return fail('BRIDGE_UNSUPPORTED_ROUTE')
    return {
      sourceChainId,
      destinationChainId,
      asset: isEurc ? 'eurc' : 'usdc',
      bridgeCapabilityId: isEurc
        ? 'bridge-mayan-swift-v2-eurc-sol-eth'
        : 'bridge-mayan-swift-v2-usdc-sol-eth',
      sourceTokenDeploymentId,
      destinationTokenDeploymentId,
      sourceTokenAddress: isEurc ? SOLANA_EURC_ADDRESS : SOLANA_USDC_ADDRESS,
      destinationTokenAddress: isEurc ? ETHEREUM_EURC_ADDRESS : ETHEREUM_USDC_ADDRESS,
      sourceTokenStandard: 'spl-token',
      destinationTokenStandard: 'erc20',
      sourceProviderChainId: SOLANA_PROVIDER_CHAIN_ID,
      destinationProviderChainId: ETHEREUM_PROVIDER_CHAIN_ID,
      sourceWormholeChainId: SOLANA_WORMHOLE_CHAIN_ID,
      destinationWormholeChainId: ETHEREUM_WORMHOLE_CHAIN_ID,
      sourceName: SOLANA_NAME,
      destinationName: ETHEREUM_NAME,
      sourceTokenName: isEurc ? 'EuroC' : 'USD Coin',
      destinationTokenName: isEurc ? 'EuroC' : 'USD Coin',
      sourceTokenMint: isEurc ? SOLANA_EURC_ADDRESS : SOLANA_USDC_ADDRESS,
      destinationTokenMint: isEurc ? '' : MAYAN_USDC_MINT,
      sourceUsdcDeploymentId: SOLANA_USDC_DEPLOYMENT_ID,
      sourceUsdcAddress: SOLANA_USDC_ADDRESS,
      sourceUsdcStandard: 'spl-token',
      swiftContract: SOLANA_SWIFT_PROGRAM,
      forwarderAddress: null,
      forwarderFunctionSelector: null,
    }
  }
  return fail('BRIDGE_UNSUPPORTED_ROUTE')
}

const findCapability = (facts: DirectionFacts): BridgeCapability => {
  const capability = BRIDGE_CAPABILITIES.find(
    (entry) =>
      entry.bridgeCapabilityId === facts.bridgeCapabilityId &&
      entry.sourceChainId === facts.sourceChainId &&
      entry.destinationChainId === facts.destinationChainId &&
      entry.sourceTokenDeploymentId === facts.sourceTokenDeploymentId &&
      entry.destinationTokenDeploymentId === facts.destinationTokenDeploymentId,
  )
  if (!capability) fail('BRIDGE_UNSUPPORTED_ROUTE')
  return capability as BridgeCapability
}

const validateCatalogDirection = (facts: DirectionFacts): void => {
  const sourceToken = getTokenDeployment(facts.sourceTokenDeploymentId)
  const destinationToken = getTokenDeployment(facts.destinationTokenDeploymentId)
  const sourceUsdc = getTokenDeployment(facts.sourceUsdcDeploymentId)
  if (
    !catalogTokenMatches(sourceToken, {
      deploymentId: facts.sourceTokenDeploymentId,
      chainId: facts.sourceChainId,
      address: facts.sourceTokenAddress,
      standard: facts.sourceTokenStandard,
      decimals: 6,
    }) ||
    !catalogTokenMatches(destinationToken, {
      deploymentId: facts.destinationTokenDeploymentId,
      chainId: facts.destinationChainId,
      address: facts.destinationTokenAddress,
      standard: facts.destinationTokenStandard,
      decimals: 6,
    }) ||
    !catalogTokenMatches(sourceUsdc, {
      deploymentId: facts.sourceUsdcDeploymentId,
      chainId: facts.sourceChainId,
      address: facts.sourceUsdcAddress,
      standard: facts.sourceUsdcStandard,
      decimals: 6,
    })
  ) {
    fail('BRIDGE_UNSUPPORTED_ROUTE')
  }
}

const validateCapability = (
  capability: BridgeCapability,
  facts: DirectionFacts,
): void => {
  const expected: BridgeCapability = {
    bridgeCapabilityId: facts.bridgeCapabilityId,
    providerId: 'mayan-swift-v2',
    capabilityKind: 'external-provider-dynamic',
    sourceChainId: facts.sourceChainId,
    destinationChainId: facts.destinationChainId,
    sourceTokenDeploymentId: facts.sourceTokenDeploymentId,
    destinationTokenDeploymentId: facts.destinationTokenDeploymentId,
    sourceTokenAddress: facts.sourceTokenAddress,
    destinationTokenAddress: facts.destinationTokenAddress,
    sourceTokenStandard: facts.sourceTokenStandard,
    destinationTokenStandard: facts.destinationTokenStandard,
    sourceTokenDecimals: 6,
    destinationTokenDecimals: 6,
    sourceProviderChainName: facts.sourceName,
    destinationProviderChainName: facts.destinationName,
    sourceProviderChainId: facts.sourceProviderChainId,
    destinationProviderChainId: facts.destinationProviderChainId,
    sourceWormholeChainId: facts.sourceWormholeChainId,
    destinationWormholeChainId: facts.destinationWormholeChainId,
    sourceUsdcDeploymentId: facts.sourceUsdcDeploymentId,
    sourceUsdcAddress: facts.sourceUsdcAddress,
    sourceUsdcStandard: facts.sourceUsdcStandard,
    sourceUsdcDecimals: 6,
    swiftContract: facts.swiftContract,
    forwarderAddress: facts.sourceChainId === ETHEREUM_CHAIN_ID ? ETHEREUM_FORWARDER : null,
    forwarderFunctionSelector: facts.sourceChainId === ETHEREUM_CHAIN_ID
      ? facts.asset === 'usdc'
        ? ETHEREUM_USDC_FORWARDER_SELECTOR
        : ETHEREUM_EURC_FORWARDER_SELECTOR
      : null,
    jupiterProgramAddress: facts.sourceChainId === SOLANA_CHAIN_ID && facts.asset === 'eurc'
      ? SOLANA_JUPITER_V6
      : null,
    builderEndpoint: DEFAULT_BUILDER_ENDPOINT,
    explorerEndpoint: DEFAULT_EXPLORER_ENDPOINT,
    dependencies: facts.asset === 'usdc'
      ? [...DIRECT_USDC_DEPENDENCIES]
      : facts.sourceChainId === SOLANA_CHAIN_ID
        ? [...DEPENDENCIES, 'jupiter-v6-source-swap']
        : [...DEPENDENCIES],
    status: 'active',
  }
  const actualKeys = Object.keys(capability).sort()
  const expectedKeys = Object.keys(expected).sort()
  if (actualKeys.length !== expectedKeys.length || actualKeys.some((key, index) => key !== expectedKeys[index])) {
    fail('BRIDGE_UNSUPPORTED_ROUTE')
  }
  for (const key of expectedKeys) {
    const actual = capability[key as keyof BridgeCapability]
    const wanted = expected[key as keyof BridgeCapability]
    if (Array.isArray(actual) || Array.isArray(wanted)) {
      if (JSON.stringify(actual) !== JSON.stringify(wanted)) fail('BRIDGE_UNSUPPORTED_ROUTE')
    } else if (actual !== wanted) {
      fail('BRIDGE_UNSUPPORTED_ROUTE')
    }
  }
}

export const validateBridgeRoute = (
  request: unknown,
): { readonly request: MayanSwiftV2QuoteRequest; readonly facts: DirectionFacts; readonly capability: BridgeCapability } => {
  const value = requireRecord(request, 'BRIDGE_INVALID_ARGUMENT')
  const keys = new Set([
    'sourceChainId',
    'destinationChainId',
    'sourceTokenDeploymentId',
    'destinationTokenDeploymentId',
    'amountIn',
    'slippageBps',
  ])
  if (Object.keys(value).some((key) => !keys.has(key))) fail('BRIDGE_INVALID_ARGUMENT')
  const sourceChainId = requireString(value.sourceChainId, 'BRIDGE_INVALID_ARGUMENT')
  const destinationChainId = requireString(value.destinationChainId, 'BRIDGE_INVALID_ARGUMENT')
  const sourceTokenDeploymentId = requireString(
    value.sourceTokenDeploymentId,
    'BRIDGE_INVALID_ARGUMENT',
  )
  const destinationTokenDeploymentId = requireString(
    value.destinationTokenDeploymentId,
    'BRIDGE_INVALID_ARGUMENT',
  )
  const amountIn = normalizePositiveUint64(value.amountIn, 'BRIDGE_INVALID_ARGUMENT')
  const slippageBps = normalizeSlippage(value.slippageBps, 'BRIDGE_INVALID_ARGUMENT')
  const facts = directionFacts(
    sourceChainId,
    destinationChainId,
    sourceTokenDeploymentId,
    destinationTokenDeploymentId,
  )
  validateCatalogDirection(facts)
  const capability = findCapability(facts)
  validateCapability(capability, facts)
  return {
    request: {
      sourceChainId,
      destinationChainId,
      sourceTokenDeploymentId,
      destinationTokenDeploymentId,
      amountIn: amountIn.source,
      slippageBps,
    },
    facts,
    capability,
  }
}
