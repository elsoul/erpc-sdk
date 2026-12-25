export type BridgeErrorCode =
  | 'BRIDGE_INVALID_ARGUMENT'
  | 'BRIDGE_UNSUPPORTED_ROUTE'
  | 'BRIDGE_PROVIDER_AUTH_REQUIRED'
  | 'BRIDGE_PROVIDER_TRANSPORT'
  | 'BRIDGE_PROVIDER_HTTP'
  | 'BRIDGE_PROVIDER_INVALID_RESPONSE'
  | 'BRIDGE_QUOTE_UNAVAILABLE'
  | 'BRIDGE_QUOTE_EXPIRED'
  | 'BRIDGE_QUOTE_MISMATCH'
  | 'BRIDGE_BUILD_INVALID'
  | 'BRIDGE_LOCAL_RPC_REQUIRED'
  | 'BRIDGE_SOURCE_RPC_TRANSPORT'
  | 'BRIDGE_SOURCE_RPC_INVALID_RESPONSE'
  | 'BRIDGE_LOCAL_PLAN_INVALID'
  | 'BRIDGE_LOCAL_BUILD_INVALID'
  | 'BRIDGE_STATUS_NOT_FOUND'
  | 'BRIDGE_TIMEOUT'
  | 'BRIDGE_ABORTED'

export const BRIDGE_ERROR_MESSAGES: Readonly<
  Record<BridgeErrorCode, string>
> = /* @__PURE__ */ Object.freeze({
  BRIDGE_INVALID_ARGUMENT: 'Bridge request is invalid',
  BRIDGE_UNSUPPORTED_ROUTE: 'Bridge route is unsupported',
  BRIDGE_PROVIDER_AUTH_REQUIRED: 'Bridge provider authentication is required',
  BRIDGE_PROVIDER_TRANSPORT: 'Bridge provider transport failed',
  BRIDGE_PROVIDER_HTTP: 'Bridge provider HTTP request failed',
  BRIDGE_PROVIDER_INVALID_RESPONSE: 'Bridge provider response is invalid',
  BRIDGE_QUOTE_UNAVAILABLE: 'Bridge quote is unavailable',
  BRIDGE_QUOTE_EXPIRED: 'Bridge quote is expired',
  BRIDGE_QUOTE_MISMATCH: 'Bridge quote does not match the request',
  BRIDGE_BUILD_INVALID: 'Bridge provider build is invalid',
  BRIDGE_LOCAL_RPC_REQUIRED: 'Bridge local source RPC is required',
  BRIDGE_SOURCE_RPC_TRANSPORT: 'Bridge source RPC transport failed',
  BRIDGE_SOURCE_RPC_INVALID_RESPONSE: 'Bridge source RPC response is invalid',
  BRIDGE_LOCAL_PLAN_INVALID: 'Bridge local source-swap plan is invalid',
  BRIDGE_LOCAL_BUILD_INVALID: 'Bridge local unsigned build is invalid',
  BRIDGE_STATUS_NOT_FOUND: 'Bridge status was not found',
  BRIDGE_TIMEOUT: 'Bridge provider request timed out',
  BRIDGE_ABORTED: 'Bridge provider request was aborted',
})

/** Why a local build was refused, when the caller can do something about it. */
export type BridgeErrorReason =
  /** The quote may lock the tokens for more than a day. Ask for another quote. */
  | 'deadline-too-far'
  /** The quote takes too much out of an order that is refunded. Ask for another quote. */
  | 'refund-fees-too-high'
  /** The quote lets the swap of the EURC give too little USDC. Ask for another quote. */
  | 'minimum-too-low'
  /** The SDK found no fresh price. Pass `minimumSourceUsdcAmount`, or try again later. */
  | 'price-unavailable'
  /** The wallet holds less EURC than the order takes, or no SOL at all. */
  | 'insufficient-balance'
  /** The wallet is no plain account, or its EURC or USDC account is frozen, or has a delegate or a close authority. */
  | 'wallet-not-supported'
  /** The swap uses a program, or an account of the wallet, that the SDK does not allow. Prepare again. */
  | 'route-not-supported'
  /** The swap uses more accounts than a transaction can name. Prepare again, or ask for a smaller amount. */
  | 'transaction-too-large'

export class BridgeError extends Error {
  readonly code: BridgeErrorCode
  readonly status?: number
  readonly reason?: BridgeErrorReason

  constructor(code: BridgeErrorCode, status?: number, reason?: BridgeErrorReason) {
    super(BRIDGE_ERROR_MESSAGES[code] + (reason === undefined ? '' : `: ${reason}`))
    this.name = 'BridgeError'
    this.code = code
    if (status !== undefined) this.status = status
    if (reason !== undefined) this.reason = reason
  }
}

export const fail = (code: BridgeErrorCode, status?: number): never => {
  throw new BridgeError(code, status)
}
