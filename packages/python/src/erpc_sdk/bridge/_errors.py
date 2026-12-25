"""The errors of the bridge client and their fixed messages."""

from __future__ import annotations

from enum import StrEnum
from typing import Final, NoReturn

from ..errors import _reduce_error


class BridgeErrorCode(StrEnum):
    """Stable machine-readable bridge errors."""

    INVALID_ARGUMENT = "BRIDGE_INVALID_ARGUMENT"
    UNSUPPORTED_ROUTE = "BRIDGE_UNSUPPORTED_ROUTE"
    PROVIDER_AUTH_REQUIRED = "BRIDGE_PROVIDER_AUTH_REQUIRED"
    PROVIDER_TRANSPORT = "BRIDGE_PROVIDER_TRANSPORT"
    PROVIDER_HTTP = "BRIDGE_PROVIDER_HTTP"
    PROVIDER_INVALID_RESPONSE = "BRIDGE_PROVIDER_INVALID_RESPONSE"
    QUOTE_UNAVAILABLE = "BRIDGE_QUOTE_UNAVAILABLE"
    QUOTE_EXPIRED = "BRIDGE_QUOTE_EXPIRED"
    QUOTE_MISMATCH = "BRIDGE_QUOTE_MISMATCH"
    BUILD_INVALID = "BRIDGE_BUILD_INVALID"
    STATUS_NOT_FOUND = "BRIDGE_STATUS_NOT_FOUND"
    TIMEOUT = "BRIDGE_TIMEOUT"
    ABORTED = "BRIDGE_ABORTED"
    LOCAL_RPC_REQUIRED = "BRIDGE_LOCAL_RPC_REQUIRED"
    SOURCE_RPC_TRANSPORT = "BRIDGE_SOURCE_RPC_TRANSPORT"
    SOURCE_RPC_INVALID_RESPONSE = "BRIDGE_SOURCE_RPC_INVALID_RESPONSE"
    LOCAL_PLAN_INVALID = "BRIDGE_LOCAL_PLAN_INVALID"
    LOCAL_BUILD_INVALID = "BRIDGE_LOCAL_BUILD_INVALID"

    BRIDGE_INVALID_ARGUMENT = INVALID_ARGUMENT
    BRIDGE_UNSUPPORTED_ROUTE = UNSUPPORTED_ROUTE
    BRIDGE_PROVIDER_AUTH_REQUIRED = PROVIDER_AUTH_REQUIRED
    BRIDGE_PROVIDER_TRANSPORT = PROVIDER_TRANSPORT
    BRIDGE_PROVIDER_HTTP = PROVIDER_HTTP
    BRIDGE_PROVIDER_INVALID_RESPONSE = PROVIDER_INVALID_RESPONSE
    BRIDGE_QUOTE_UNAVAILABLE = QUOTE_UNAVAILABLE
    BRIDGE_QUOTE_EXPIRED = QUOTE_EXPIRED
    BRIDGE_QUOTE_MISMATCH = QUOTE_MISMATCH
    BRIDGE_BUILD_INVALID = BUILD_INVALID
    BRIDGE_STATUS_NOT_FOUND = STATUS_NOT_FOUND
    BRIDGE_TIMEOUT = TIMEOUT
    BRIDGE_ABORTED = ABORTED
    BRIDGE_LOCAL_RPC_REQUIRED = LOCAL_RPC_REQUIRED
    BRIDGE_SOURCE_RPC_TRANSPORT = SOURCE_RPC_TRANSPORT
    BRIDGE_SOURCE_RPC_INVALID_RESPONSE = SOURCE_RPC_INVALID_RESPONSE
    BRIDGE_LOCAL_PLAN_INVALID = LOCAL_PLAN_INVALID
    BRIDGE_LOCAL_BUILD_INVALID = LOCAL_BUILD_INVALID


BRIDGE_ERROR_MESSAGES: Final[dict[BridgeErrorCode, str]] = {
    BridgeErrorCode.INVALID_ARGUMENT: "Bridge request is invalid",
    BridgeErrorCode.UNSUPPORTED_ROUTE: "Bridge route is unsupported",
    BridgeErrorCode.PROVIDER_AUTH_REQUIRED: "Bridge provider authentication is required",
    BridgeErrorCode.PROVIDER_TRANSPORT: "Bridge provider transport failed",
    BridgeErrorCode.PROVIDER_HTTP: "Bridge provider HTTP request failed",
    BridgeErrorCode.PROVIDER_INVALID_RESPONSE: "Bridge provider response is invalid",
    BridgeErrorCode.QUOTE_UNAVAILABLE: "Bridge quote is unavailable",
    BridgeErrorCode.QUOTE_EXPIRED: "Bridge quote is expired",
    BridgeErrorCode.QUOTE_MISMATCH: "Bridge quote does not match the request",
    BridgeErrorCode.BUILD_INVALID: "Bridge provider build is invalid",
    BridgeErrorCode.STATUS_NOT_FOUND: "Bridge status was not found",
    BridgeErrorCode.TIMEOUT: "Bridge provider request timed out",
    BridgeErrorCode.ABORTED: "Bridge provider request was aborted",
    BridgeErrorCode.LOCAL_RPC_REQUIRED: "Bridge local source RPC is required",
    BridgeErrorCode.SOURCE_RPC_TRANSPORT: "Bridge source RPC transport failed",
    BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE: "Bridge source RPC response is invalid",
    BridgeErrorCode.LOCAL_PLAN_INVALID: "Bridge local source-swap plan is invalid",
    BridgeErrorCode.LOCAL_BUILD_INVALID: "Bridge local unsigned build is invalid",
}


class BridgeError(Exception):
    """Secret-free, stable error raised by the standalone bridge client.

    `reason` says why a local build was refused, when the caller can do something about it.
    It is None for every other error, and otherwise one of these texts:

    - "deadline-too-far": the quote may lock the tokens for more than a day. Ask for another
      quote.
    - "refund-fees-too-high": the quote takes too much out of an order that is refunded. Ask
      for another quote.
    - "minimum-too-low": the quote lets the swap of the EURC give too little USDC. Ask for
      another quote.
    - "price-unavailable": the SDK found no fresh price. Pass `minimumSourceUsdcAmount`, or
      try again later.
    - "insufficient-balance": the wallet holds less EURC than the order takes, or no SOL at all.
    - "wallet-not-supported": the wallet is no plain account, or its EURC or USDC account is
      frozen, or has a delegate or a close authority.
    - "route-not-supported": the swap uses a program, or an account of the wallet, that the
      SDK does not allow. Prepare again.
    - "transaction-too-large": the swap uses more accounts than a transaction can name.
      Prepare again, or ask for a smaller amount.
    """

    code: BridgeErrorCode
    status: int | None
    reason: str | None = None

    def __init__(
        self, code: BridgeErrorCode, status: int | None = None, reason: str | None = None
    ) -> None:
        self.code = code
        self.status = status
        self.reason = reason
        message = BRIDGE_ERROR_MESSAGES[code]
        super().__init__(message if reason is None else f"{message}: {reason}")

    __reduce__ = _reduce_error


def _fail(
    code: BridgeErrorCode, status: int | None = None, reason: str | None = None
) -> NoReturn:
    raise BridgeError(code, status, reason) from None
