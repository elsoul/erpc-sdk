// Runs a prepared swap with eth_call.

import { ErpcJsonRpcError } from '../errors'
import type { RpcSendOptions } from '../rpc/types'
import { deepFreeze } from '../shared/values'
import {
  abiCall,
  blockHeader,
  encodeAddressArgument,
  executionUintArrayOfTwo,
  executionUintWord,
  parseDecimalQuantity,
  rpcRequest,
  rpcSelector,
} from './abi'
import { executionFail } from './errors'
import { assertExecutionDeadline } from './execution'
import { currentClockSeconds, ERC20_ALLOWANCE_SELECTOR } from './request'
import { assertFreshnessAtNow } from './state'
import type {
  ExactInputSwapSimulation,
  PreparedExecutionContext,
  SwapClientOptions,
} from './types'

const isRecognizedExecutionRevert = (error: unknown): boolean => {
  if (!(error instanceof ErpcJsonRpcError)) return false
  if (![3, -32000, -32015, -32603].includes(error.rpcCode)) return false
  const message = error.message.toLowerCase()
  return (
    message.includes('execution reverted') ||
    message.includes('transaction reverted') ||
    message.includes('vm execution error') ||
    /^revert(?:ed)?(?:\b|:)/u.test(message)
  )
}

export const simulateExecutionContext = async (
  context: PreparedExecutionContext,
  options: SwapClientOptions,
  requestOptions?: RpcSendOptions,
): Promise<ExactInputSwapSimulation> => {
  const { normalized, capability, transport, state, preparation } = context
  const selector = rpcSelector(state.initial.hash)
  const inputAddress = preparation.allowance.tokenAddress
  const allowanceData = `${ERC20_ALLOWANCE_SELECTOR}${encodeAddressArgument(
    normalized.sender,
  )}${encodeAddressArgument(capability.routerAddress)}`
  const allowanceRaw = await rpcRequest(transport, 'eth_call', [
    abiCall(inputAddress, allowanceData),
    selector,
  ], requestOptions)
  const currentAllowance = executionUintWord(
    allowanceRaw,
    'SWAP_INSUFFICIENT_ALLOWANCE',
  )
  if (currentAllowance < normalized.normalized.amountIn) {
    executionFail('SWAP_INSUFFICIENT_ALLOWANCE')
  }

  let simulationRaw: unknown
  try {
    simulationRaw = await rpcRequest(transport, 'eth_call', [
      {
        from: preparation.transaction.from,
        to: preparation.transaction.to,
        data: preparation.transaction.data,
        value: '0x0',
      },
      selector,
    ], requestOptions)
  } catch (error) {
    if (isRecognizedExecutionRevert(error)) {
      executionFail('SWAP_SIMULATION_REVERTED')
    }
    throw error
  }

  const latestAfterSimulation = blockHeader(
    await rpcRequest(
      transport,
      'eth_getBlockByNumber',
      ['latest', false],
      requestOptions,
    ),
  )
  const completionClock = BigInt(currentClockSeconds(options.clock))
  assertFreshnessAtNow(
    { initial: state.initial, latestAfterReads: latestAfterSimulation },
    normalized.normalized.freshness,
    completionClock,
  )

  const amounts = executionUintArrayOfTwo(simulationRaw)
  const quoteAmountOut = parseDecimalQuantity(
    preparation.quote.amountOut,
    'SWAP_ARITHMETIC',
  )
  const minimumAmountOut = parseDecimalQuantity(
    preparation.minimumAmountOut,
    'SWAP_ARITHMETIC',
  )
  if (
    amounts[0] !== normalized.normalized.amountIn ||
    amounts[1] !== quoteAmountOut ||
    amounts[1] < minimumAmountOut
  ) {
    executionFail('SWAP_INVALID_SIMULATION')
  }

  // Keep the completion check immediately adjacent to the returned result so
  // an expired deadline cannot be handed to the caller after decoding.
  assertExecutionDeadline(
    normalized,
    state.initial.timestamp,
    BigInt(currentClockSeconds(options.clock)),
  )

  return deepFreeze({
    simulationKind: 'evm-call' as const,
    preparation,
    snapshot: preparation.quote.snapshot,
    currentAllowance: currentAllowance.toString(10),
    amounts: [
      amounts[0].toString(10),
      amounts[1].toString(10),
    ] as const,
    amountOut: amounts[1].toString(10),
  })
}
