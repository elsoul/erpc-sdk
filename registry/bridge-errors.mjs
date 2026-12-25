// The words of the bridge errors, the same in every package.

export const BRIDGE_ERROR_MESSAGES = Object.freeze({
  BRIDGE_INVALID_ARGUMENT: "Bridge request is invalid",
  BRIDGE_UNSUPPORTED_ROUTE: "Bridge route is unsupported",
  BRIDGE_PROVIDER_AUTH_REQUIRED: "Bridge provider authentication is required",
  BRIDGE_PROVIDER_TRANSPORT: "Bridge provider transport failed",
  BRIDGE_PROVIDER_HTTP: "Bridge provider HTTP request failed",
  BRIDGE_PROVIDER_INVALID_RESPONSE: "Bridge provider response is invalid",
  BRIDGE_QUOTE_UNAVAILABLE: "Bridge quote is unavailable",
  BRIDGE_QUOTE_EXPIRED: "Bridge quote is expired",
  BRIDGE_QUOTE_MISMATCH: "Bridge quote does not match the request",
  BRIDGE_BUILD_INVALID: "Bridge provider build is invalid",
  BRIDGE_STATUS_NOT_FOUND: "Bridge status was not found",
  BRIDGE_TIMEOUT: "Bridge provider request timed out",
  BRIDGE_ABORTED: "Bridge provider request was aborted",
  BRIDGE_LOCAL_RPC_REQUIRED: "Bridge local source RPC is required",
  BRIDGE_SOURCE_RPC_TRANSPORT: "Bridge source RPC transport failed",
  BRIDGE_SOURCE_RPC_INVALID_RESPONSE: "Bridge source RPC response is invalid",
  BRIDGE_LOCAL_PLAN_INVALID: "Bridge local source-swap plan is invalid",
  BRIDGE_LOCAL_BUILD_INVALID: "Bridge local unsigned build is invalid",
});

/** Why a local step refuses, when the caller can do something about it. It ends the message. */
export const BRIDGE_ERROR_REASONS = Object.freeze([
  "deadline-too-far",
  "refund-fees-too-high",
  "minimum-too-low",
  "price-unavailable",
  "insufficient-balance",
  "wallet-not-supported",
  "route-not-supported",
  "transaction-too-large",
]);
