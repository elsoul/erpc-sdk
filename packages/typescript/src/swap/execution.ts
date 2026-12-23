// Checks the router, and builds the unsigned call of a swap.

import {
  SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST,
  SWAP_EXECUTION_FUNCTION_SELECTOR,
} from '../generated/swap_execution_capabilities'
import type { RpcSendOptions } from '../rpc/types'
import { deepFreeze } from '../shared/values'
import type { TokenDeployment } from '../token_catalog'
import type { HttpJsonRpcTransport } from '../transport/http'
import {
  abiCall,
  blockHeader,
  encodeAddressArgument,
  ensureUint256,
  executionAddressWord,
  executionUintArrayOfTwo,
  parseDecimalQuantity,
  parseExecutionHexBytes,
  rpcRequest,
  rpcSelector,
} from './abi'
import { executionFail } from './errors'
import { calculateQuote, quoteResult } from './quote'
import {
  currentClockSeconds,
  LOWERCASE_EVM_ADDRESS,
  ROUTER_FACTORY_SELECTOR,
  ROUTER_GET_AMOUNTS_OUT_SELECTOR,
} from './request'
import { assertFreshness, assertFreshnessAtNow, readEvmState } from './state'
import type {
  ExactInputQuoteResult,
  ExactInputSwapPreparation,
  NormalizedExecutionRequest,
  PreparedExecutionContext,
  SwapClientOptions,
  SwapExecutionCapability,
} from './types'

const encodeUint256Word = (value: bigint): string =>
  ensureUint256(value).toString(16).padStart(64, '0')

const executionTokenAddress = (token: TokenDeployment): string => {
  if (typeof token.address !== 'string' || !LOWERCASE_EVM_ADDRESS.test(token.address)) {
    executionFail('SWAP_INVALID_SIMULATION')
  }
  return token.address.toLowerCase()
}

const executionGetAmountsOutData = (
  amountIn: bigint,
  inputAddress: string,
  outputAddress: string,
): string =>
  `${ROUTER_GET_AMOUNTS_OUT_SELECTOR}${encodeUint256Word(amountIn)}${encodeUint256Word(
    0x40n,
  )}${encodeUint256Word(2n)}${encodeAddressArgument(
    inputAddress,
  )}${encodeAddressArgument(outputAddress)}`

const executionSwapData = (
  amountIn: bigint,
  minimumAmountOut: bigint,
  inputAddress: string,
  outputAddress: string,
  recipient: string,
  deadline: bigint,
): string =>
  `${SWAP_EXECUTION_FUNCTION_SELECTOR}${encodeUint256Word(
    amountIn,
  )}${encodeUint256Word(minimumAmountOut)}${encodeUint256Word(
    0xa0n,
  )}${encodeAddressArgument(recipient)}${encodeUint256Word(
    deadline,
  )}${encodeUint256Word(2n)}${encodeAddressArgument(
    inputAddress,
  )}${encodeAddressArgument(outputAddress)}`

const buildExecutionPreparation = (
  execution: NormalizedExecutionRequest,
  capability: SwapExecutionCapability,
  quote: ExactInputQuoteResult,
): ExactInputSwapPreparation => {
  const inputAddress = executionTokenAddress(execution.normalized.input)
  const outputAddress = executionTokenAddress(execution.normalized.output)
  const quoteAmountOut = parseDecimalQuantity(quote.amountOut, 'SWAP_ARITHMETIC')
  const minimumAmountOut = ensureUint256(
    quoteAmountOut * BigInt(10000 - execution.slippageBps),
    'SWAP_ARITHMETIC',
  ) / 10000n
  if (minimumAmountOut <= 0n) {
    executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  }

  const path = [
    {
      tokenDeploymentId: execution.normalized.input.deploymentId,
      address: inputAddress,
      standard: 'erc20' as const,
      representationKind: execution.normalized.input.representationKind,
    },
    {
      tokenDeploymentId: execution.normalized.output.deploymentId,
      address: outputAddress,
      standard: 'erc20' as const,
      representationKind: execution.normalized.output.representationKind,
    },
  ] as const
  const transaction = {
    kind: 'evm-unsigned-transaction' as const,
    chainId: quote.chainId,
    from: execution.sender,
    to: capability.routerAddress,
    data: executionSwapData(
      execution.normalized.amountIn,
      minimumAmountOut,
      inputAddress,
      outputAddress,
      execution.recipient,
      execution.deadlineValue,
    ),
    value: '0' as const,
  }
  return deepFreeze({
    preparationKind: 'evm-router-v2-exact-input' as const,
    executionCapabilityId: capability.swapExecutionCapabilityId,
    executionCapabilityDigest: SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST,
    quote,
    minimumAmountOut: minimumAmountOut.toString(10),
    slippageBps: execution.slippageBps,
    deadline: execution.deadline,
    recipient: execution.recipient,
    path,
    transaction,
    allowance: {
      tokenDeploymentId: execution.normalized.input.deploymentId,
      tokenAddress: inputAddress,
      owner: execution.sender,
      spender: capability.routerAddress,
      requiredAmount: quote.amountIn,
    },
  })
}

export const assertExecutionDeadline = (
  execution: NormalizedExecutionRequest,
  quoteTimestamp: bigint,
  completionClock: bigint,
): void => {
  if (
    execution.deadlineValue <= quoteTimestamp ||
    execution.deadlineValue <= completionClock
  ) {
    executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  }
}

export const prepareExecutionContext = async (
  execution: NormalizedExecutionRequest,
  capability: SwapExecutionCapability,
  transport: HttpJsonRpcTransport,
  options: SwapClientOptions,
  requestOptions?: RpcSendOptions,
): Promise<PreparedExecutionContext> => {
  // The quote path is deliberately reused verbatim: this gives preparation
  // the existing eleven reads and the same local arithmetic/result contract.
  const state = await readEvmState(
    transport,
    execution.normalized,
    options.clock,
    requestOptions,
  )
  assertFreshness(state, execution.normalized.freshness, options.clock)
  const quote = quoteResult(
    execution.normalized,
    state,
    calculateQuote(execution.normalized, state),
  )
  if (execution.deadlineValue <= state.initial.timestamp) {
    executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  }

  const inputAddress = executionTokenAddress(execution.normalized.input)
  const outputAddress = executionTokenAddress(execution.normalized.output)
  const selector = rpcSelector(state.initial.hash)
  const routerCodeRaw = await rpcRequest(transport, 'eth_getCode', [
    capability.routerAddress,
    selector,
  ], requestOptions)
  const routerCode = parseExecutionHexBytes(routerCodeRaw)
  if (routerCode.length <= 2) executionFail('SWAP_INVALID_SIMULATION')

  const routerFactoryRaw = await rpcRequest(transport, 'eth_call', [
    abiCall(capability.routerAddress, ROUTER_FACTORY_SELECTOR),
    selector,
  ], requestOptions)
  const routerFactory = executionAddressWord(routerFactoryRaw)
  if (routerFactory !== capability.factoryAddress) {
    executionFail('SWAP_PROGRAM_MISMATCH')
  }

  const wrappedNativeRaw = await rpcRequest(transport, 'eth_call', [
    abiCall(capability.routerAddress, capability.wrappedNativeFunctionSelector),
    selector,
  ], requestOptions)
  const wrappedNative = executionAddressWord(wrappedNativeRaw)
  if (wrappedNative !== capability.wrappedNativeTokenAddress) {
    executionFail('SWAP_PROGRAM_MISMATCH')
  }

  const amountsOutRaw = await rpcRequest(transport, 'eth_call', [
    abiCall(
      capability.routerAddress,
      executionGetAmountsOutData(
        execution.normalized.amountIn,
        inputAddress,
        outputAddress,
      ),
    ),
    selector,
  ], requestOptions)
  const amountsOut = executionUintArrayOfTwo(amountsOutRaw)
  const quoteAmountOut = parseDecimalQuantity(quote.amountOut, 'SWAP_ARITHMETIC')
  if (
    amountsOut[0] !== execution.normalized.amountIn ||
    amountsOut[1] !== quoteAmountOut
  ) {
    executionFail('SWAP_INVALID_SIMULATION')
  }

  const latestAfterRouterReads = blockHeader(
    await rpcRequest(
      transport,
      'eth_getBlockByNumber',
      ['latest', false],
      requestOptions,
    ),
  )

  // The final latest read is the freshness/reorg check for the router reads.
  const completionClock = BigInt(currentClockSeconds(options.clock))
  assertFreshnessAtNow(
    {
      initial: state.initial,
      latestAfterReads: latestAfterRouterReads,
    },
    execution.normalized.freshness,
    completionClock,
  )

  const preparation = buildExecutionPreparation(execution, capability, quote)
  assertExecutionDeadline(
    execution,
    state.initial.timestamp,
    BigInt(currentClockSeconds(options.clock)),
  )
  return { normalized: execution, capability, transport, state, quote, preparation }
}
