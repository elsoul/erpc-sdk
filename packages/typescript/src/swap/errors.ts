export type SwapQuoteErrorCode =
  | 'SWAP_INVALID_ARGUMENT'
  | 'SWAP_UNSUPPORTED_CHAIN'
  | 'SWAP_UNKNOWN_POOL'
  | 'SWAP_UNKNOWN_TOKEN'
  | 'SWAP_TOKEN_NOT_ACTIVE'
  | 'SWAP_UNSUPPORTED_TOKEN_STANDARD'
  | 'SWAP_UNSUPPORTED_ADAPTER'
  | 'SWAP_UNSUPPORTED_TOKEN'
  | 'SWAP_CHAIN_MISMATCH'
  | 'SWAP_POOL_TOKEN_MISMATCH'
  | 'SWAP_PROGRAM_MISMATCH'
  | 'SWAP_INVALID_POOL_STATE'
  | 'SWAP_STATE_STALE'
  | 'SWAP_INSUFFICIENT_LIQUIDITY'
  | 'SWAP_ARITHMETIC'

export const SWAP_QUOTE_ERROR_MESSAGES: Readonly<
  Record<SwapQuoteErrorCode, string>
> = /* @__PURE__ */ Object.freeze({
  SWAP_INVALID_ARGUMENT: 'Swap request is invalid',
  SWAP_UNSUPPORTED_CHAIN: 'Swap chain is unsupported',
  SWAP_UNKNOWN_POOL: 'Swap pool is unknown',
  SWAP_UNKNOWN_TOKEN: 'Swap token is unknown',
  SWAP_TOKEN_NOT_ACTIVE: 'Swap token is not active',
  SWAP_UNSUPPORTED_TOKEN_STANDARD: 'Swap token standard is unsupported',
  SWAP_UNSUPPORTED_ADAPTER: 'Swap adapter is unsupported',
  SWAP_UNSUPPORTED_TOKEN: 'Swap token is unsupported for the selected pool',
  SWAP_CHAIN_MISMATCH: 'Swap chain does not match the selected records',
  SWAP_POOL_TOKEN_MISMATCH: 'Swap pool tokens do not match the request',
  SWAP_PROGRAM_MISMATCH: 'Swap program does not match the selected records',
  SWAP_INVALID_POOL_STATE: 'Swap pool state is invalid',
  SWAP_STATE_STALE: 'Swap pool state is stale',
  SWAP_INSUFFICIENT_LIQUIDITY: 'Swap pool liquidity is insufficient',
  SWAP_ARITHMETIC: 'Swap arithmetic overflowed or produced an invalid result',
})

export class SwapQuoteError extends Error {
  readonly code: SwapQuoteErrorCode

  constructor(code: SwapQuoteErrorCode) {
    super(SWAP_QUOTE_ERROR_MESSAGES[code])
    this.name = 'SwapQuoteError'
    this.code = code
  }
}

export type SwapExecutionErrorCode =
  | 'SWAP_EXECUTION_INVALID_ARGUMENT'
  | 'SWAP_UNSUPPORTED_EXECUTION'
  | 'SWAP_PROGRAM_MISMATCH'
  | 'SWAP_INSUFFICIENT_ALLOWANCE'
  | 'SWAP_SIMULATION_REVERTED'
  | 'SWAP_INVALID_SIMULATION'

export const SWAP_EXECUTION_ERROR_MESSAGES: Readonly<
  Record<SwapExecutionErrorCode, string>
> = /* @__PURE__ */ Object.freeze({
  SWAP_EXECUTION_INVALID_ARGUMENT: 'Swap execution request is invalid',
  SWAP_UNSUPPORTED_EXECUTION:
    'Swap execution is unsupported for the selected records',
  SWAP_PROGRAM_MISMATCH: 'Swap program does not match the selected records',
  SWAP_INSUFFICIENT_ALLOWANCE: 'Swap allowance is insufficient',
  SWAP_SIMULATION_REVERTED: 'Swap simulation reverted',
  SWAP_INVALID_SIMULATION: 'Swap simulation result is invalid',
})

export class SwapExecutionError extends Error {
  readonly code: SwapExecutionErrorCode

  constructor(code: SwapExecutionErrorCode) {
    super(SWAP_EXECUTION_ERROR_MESSAGES[code])
    this.name = 'SwapExecutionError'
    this.code = code
  }
}

export function swapFail(code: SwapQuoteErrorCode): never {
  throw new SwapQuoteError(code)
}

export function executionFail(code: SwapExecutionErrorCode): never {
  throw new SwapExecutionError(code)
}
