// Computes the output of a swap from the reserves of the pool.

import { DEX_CATALOG_CONTENT_DIGEST, DEX_CHAIN_IDS } from '../dex_catalog'
import { deepFreeze } from '../shared/values'
import { getTokenDeployment, TOKEN_CATALOG_CONTENT_DIGEST } from '../token_catalog'
import type { HttpJsonRpcTransport } from '../transport/http'
import { ensureUint256, parseDecimalQuantity } from './abi'
import { swapFail } from './errors'
import type {
  EvmState,
  ExactInputQuoteResult,
  NormalizedRequest,
  SwapClientOptions,
} from './types'

export const calculateQuote = (
  normalized: NormalizedRequest,
  state: EvmState,
): { readonly amountOut: bigint; readonly feeNumerator: bigint; readonly feeDenominator: bigint } => {
  const feeNumerator = parseDecimalQuantity(
    normalized.pool.adapter.feeNumerator,
    'SWAP_ARITHMETIC',
  )
  const feeDenominator = parseDecimalQuantity(
    normalized.pool.adapter.feeDenominator,
    'SWAP_ARITHMETIC',
  )
  if (feeDenominator <= feeNumerator) swapFail('SWAP_ARITHMETIC')

  const token0 = getTokenDeployment(normalized.pool.token0DeploymentId)
  if (!token0?.address || !normalized.input.address || !normalized.output.address) {
    swapFail('SWAP_INVALID_POOL_STATE')
  }
  const inputIsToken0 = normalized.input.address.toLowerCase() === token0.address
  const reserveIn = inputIsToken0 ? state.reserves.reserve0 : state.reserves.reserve1
  const reserveOut = inputIsToken0 ? state.reserves.reserve1 : state.reserves.reserve0
  if (reserveIn <= 0n || reserveOut <= 0n) swapFail('SWAP_INSUFFICIENT_LIQUIDITY')

  const adjusted = ensureUint256(
    normalized.amountIn * (feeDenominator - feeNumerator),
  )
  const denominator = ensureUint256(reserveIn * feeDenominator + adjusted)
  if (denominator <= 0n) swapFail('SWAP_ARITHMETIC')
  const numerator = ensureUint256(adjusted * reserveOut)
  const amountOut = numerator / denominator
  ensureUint256(amountOut)
  if (amountOut <= 0n || amountOut > reserveOut) {
    swapFail('SWAP_INSUFFICIENT_LIQUIDITY')
  }
  return { amountOut, feeNumerator, feeDenominator }
}

export const quoteResult = (
  normalized: NormalizedRequest,
  state: EvmState,
  result: ReturnType<typeof calculateQuote>,
): ExactInputQuoteResult => {
  const output: ExactInputQuoteResult = {
    quoteKind: 'exact-input',
    chainId: normalized.request.chainId,
    poolDefinitionId: normalized.pool.poolDefinitionId,
    dexDeploymentId: normalized.pool.dexDeploymentId,
    adapterKind: normalized.pool.adapter.kind,
    inputTokenDeploymentId: normalized.request.inputTokenDeploymentId,
    outputTokenDeploymentId: normalized.request.outputTokenDeploymentId,
    amountIn: normalized.amountIn.toString(10),
    amountOut: result.amountOut.toString(10),
    fee: {
      numerator: result.feeNumerator.toString(10),
      denominator: result.feeDenominator.toString(10),
    },
    snapshot: {
      kind: 'evm-block',
      blockNumber: state.initial.number.toString(10),
      blockHash: state.initial.hash,
      blockTimestamp: state.initial.timestamp.toString(10),
    },
    tokenCatalogDigest: TOKEN_CATALOG_CONTENT_DIGEST,
    dexCatalogDigest: DEX_CATALOG_CONTENT_DIGEST,
  }
  return deepFreeze(output)
}

export const transportForNormalized = (
  normalized: NormalizedRequest,
  options: SwapClientOptions,
): HttpJsonRpcTransport => {
  const transport =
    normalized.pool.chainId === DEX_CHAIN_IDS.ethereum
      ? options.ethereum
      : normalized.pool.chainId === DEX_CHAIN_IDS.avalancheC
        ? options.avalanche
        : undefined
  if (!transport) swapFail('SWAP_UNSUPPORTED_ADAPTER')
  return transport
}
