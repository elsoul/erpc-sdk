// Which pools can be quoted, and which swaps can be prepared.

import {
  NATIVE_WRAP_DEFINITIONS,
  type DexDeployment,
  type PoolDefinition,
} from '../dex_catalog'
import {
  SWAP_EXECUTION_CAPABILITIES_JSON,
  SWAP_EXECUTION_FUNCTION_SELECTOR,
  SWAP_EXECUTION_FUNCTION_SIGNATURE,
} from '../generated/swap_execution_capabilities'
import { getTokenDeployment, type TokenDeployment } from '../token_catalog'
import { executionFail } from './errors'
import type { NormalizedRequest, SwapExecutionCapability } from './types'

export const SUPPORTED_QUOTE_ADAPTER = 'evm-constant-product-v2'

interface SupportedQuoteCapability {
  readonly chainId: string
  readonly dexDeploymentId: string
  readonly factoryAddress: string
  readonly poolDefinitionId: string
  readonly poolAddress: string
  readonly token0DeploymentId: string
  readonly token0Address: string
  readonly token0Decimals: number
  readonly token0Standard: 'erc20'
  readonly token1DeploymentId: string
  readonly token1Address: string
  readonly token1Decimals: number
  readonly token1Standard: 'erc20'
  readonly adapterKind: typeof SUPPORTED_QUOTE_ADAPTER
  readonly feeNumerator: string
  readonly feeDenominator: string
}

// Swap eligibility is deliberately a handwritten, reviewed boundary. Catalog
// growth can add lookup and ranking records without granting RPC quote access.
const SUPPORTED_QUOTE_CAPABILITIES: readonly SupportedQuoteCapability[] =
  /* @__PURE__ */ Object.freeze([
    /* @__PURE__ */ Object.freeze({
      chainId: 'eip155:1',
      dexDeploymentId: 'dex-deployment-0001',
      factoryAddress: '0x5c69bee701ef814a2b6a3edd4b1652cb9cc5aa6f',
      poolDefinitionId: 'pool-0001',
      poolAddress: '0xb4e16d0168e52d35cacd2c6185b44281ec28c9dc',
      token0DeploymentId: 'deployment-0008',
      token0Address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      token0Decimals: 6,
      token0Standard: 'erc20',
      token1DeploymentId: 'deployment-0002',
      token1Address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
      token1Decimals: 18,
      token1Standard: 'erc20',
      adapterKind: SUPPORTED_QUOTE_ADAPTER,
      feeNumerator: '3',
      feeDenominator: '1000',
    }),
    /* @__PURE__ */ Object.freeze({
      chainId: 'eip155:43114',
      dexDeploymentId: 'dex-deployment-0002',
      factoryAddress: '0x9ad6c38be94206ca50bb0d90783181662f0cfa10',
      poolDefinitionId: 'pool-0002',
      poolAddress: '0xf4003f4efbe8691b60249e6afbd307abe7758adb',
      token0DeploymentId: 'deployment-0004',
      token0Address: '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7',
      token0Decimals: 18,
      token0Standard: 'erc20',
      token1DeploymentId: 'deployment-0009',
      token1Address: '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e',
      token1Decimals: 6,
      token1Standard: 'erc20',
      adapterKind: SUPPORTED_QUOTE_ADAPTER,
      feeNumerator: '3',
      feeDenominator: '1000',
    }),
  ])

export const matchesSupportedQuoteCapability = (
  pool: PoolDefinition,
  dex: DexDeployment,
  input: TokenDeployment,
  output: TokenDeployment,
): boolean => {
  const capability = SUPPORTED_QUOTE_CAPABILITIES.find(
    (entry) => entry.poolDefinitionId === pool.poolDefinitionId,
  )
  if (!capability) return false
  if (
    input.representationKind === 'unclassified' ||
    output.representationKind === 'unclassified'
  ) {
    return false
  }

  const matchesToken = (
    token: TokenDeployment,
    deploymentId: string,
    address: string,
    decimals: number,
    standard: 'erc20',
  ): boolean =>
    token.chainId === capability.chainId &&
    token.deploymentId === deploymentId &&
    token.address === address &&
    token.decimals === decimals &&
    token.standard === standard

  return (
    pool.chainId === capability.chainId &&
    pool.dexDeploymentId === capability.dexDeploymentId &&
    pool.address === capability.poolAddress &&
    pool.token0DeploymentId === capability.token0DeploymentId &&
    pool.token1DeploymentId === capability.token1DeploymentId &&
    dex.chainId === capability.chainId &&
    dex.dexDeploymentId === capability.dexDeploymentId &&
    dex.programAddress === capability.factoryAddress &&
    dex.adapterKind === capability.adapterKind &&
    pool.adapter.kind === capability.adapterKind &&
    pool.adapter.feeNumerator === capability.feeNumerator &&
    pool.adapter.feeDenominator === capability.feeDenominator &&
    (matchesToken(
      input,
      capability.token0DeploymentId,
      capability.token0Address,
      capability.token0Decimals,
      capability.token0Standard,
    ) ||
      matchesToken(
        input,
        capability.token1DeploymentId,
        capability.token1Address,
        capability.token1Decimals,
        capability.token1Standard,
      )) &&
    (matchesToken(
      output,
      capability.token0DeploymentId,
      capability.token0Address,
      capability.token0Decimals,
      capability.token0Standard,
    ) ||
      matchesToken(
        output,
        capability.token1DeploymentId,
        capability.token1Address,
        capability.token1Decimals,
        capability.token1Standard,
      ))
  )
}

export const executionCapabilityFor = (
  normalized: NormalizedRequest,
): SwapExecutionCapability => {
  const capability = EXECUTION_CAPABILITIES.find(
    (entry) => entry.poolDefinitionId === normalized.pool.poolDefinitionId,
  )
  if (!capability || capability.status !== 'active') {
    executionFail('SWAP_UNSUPPORTED_EXECUTION')
  }

  const token0 = getTokenDeployment(capability.token0DeploymentId)
  const token1 = getTokenDeployment(capability.token1DeploymentId)
  const wrapped = getTokenDeployment(capability.wrappedNativeTokenDeploymentId)
  const nativeWrap = NATIVE_WRAP_DEFINITIONS.find(
    (entry) =>
      entry.chainId === capability.chainId &&
      entry.wrappedTokenDeploymentId === capability.wrappedNativeTokenDeploymentId,
  )
  const matchesCapabilityToken = (
    token: TokenDeployment | undefined,
    deploymentId: string,
    address: string,
    standard: 'erc20',
  ): boolean =>
    token?.deploymentId === deploymentId &&
    token.chainId === capability.chainId &&
    token.address === address &&
    token.standard === standard &&
    token.status === 'active'

  const inputMatches =
    matchesCapabilityToken(
      normalized.input,
      capability.token0DeploymentId,
      capability.token0Address,
      capability.token0Standard,
    ) ||
    matchesCapabilityToken(
      normalized.input,
      capability.token1DeploymentId,
      capability.token1Address,
      capability.token1Standard,
    )
  const outputMatches =
    matchesCapabilityToken(
      normalized.output,
      capability.token0DeploymentId,
      capability.token0Address,
      capability.token0Standard,
    ) ||
    matchesCapabilityToken(
      normalized.output,
      capability.token1DeploymentId,
      capability.token1Address,
      capability.token1Standard,
    )

  if (
    capability.chainId !== normalized.pool.chainId ||
    capability.dexDeploymentId !== normalized.pool.dexDeploymentId ||
    capability.adapterKind !== SUPPORTED_QUOTE_ADAPTER ||
    capability.functionKind !== 'exact-input-erc20-to-erc20' ||
    capability.functionSignature !== SWAP_EXECUTION_FUNCTION_SIGNATURE ||
    capability.functionSelector !== SWAP_EXECUTION_FUNCTION_SELECTOR ||
    normalized.dex.status !== 'active' ||
    normalized.dex.programAddress !== capability.factoryAddress ||
    normalized.dex.adapterKind !== capability.adapterKind ||
    normalized.pool.status !== 'active' ||
    normalized.pool.adapter.kind !== capability.adapterKind ||
    normalized.pool.adapter.feeNumerator !== '3' ||
    normalized.pool.adapter.feeDenominator !== '1000' ||
    normalized.pool.token0DeploymentId !== capability.token0DeploymentId ||
    normalized.pool.token1DeploymentId !== capability.token1DeploymentId ||
    !inputMatches ||
    !outputMatches ||
    !token0 ||
    !token1 ||
    !wrapped ||
    wrapped.chainId !== capability.chainId ||
    wrapped.address !== capability.wrappedNativeTokenAddress ||
    wrapped.standard !== 'erc20' ||
    wrapped.status !== 'active' ||
    !nativeWrap ||
    nativeWrap.status !== 'active' ||
    nativeWrap.wrappedTokenDeploymentId !== capability.wrappedNativeTokenDeploymentId
  ) {
    executionFail('SWAP_UNSUPPORTED_EXECUTION')
  }
  return capability
}

export const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child)
    }
  }
  return value
}

const EXECUTION_CAPABILITIES = /* @__PURE__ */ deepFreeze(
  /* @__PURE__ */ JSON.parse(SWAP_EXECUTION_CAPABILITIES_JSON) as SwapExecutionCapability[],
)
