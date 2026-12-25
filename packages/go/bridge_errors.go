package erpc

// Error type, codes, and messages for the bridge client.

import "errors"

// BridgeErrorCode is the stable machine-readable code for a bridge failure.
type BridgeErrorCode string

const (
	BridgeInvalidArgument          BridgeErrorCode = "BRIDGE_INVALID_ARGUMENT"
	BridgeUnsupportedRoute         BridgeErrorCode = "BRIDGE_UNSUPPORTED_ROUTE"
	BridgeProviderAuthRequired     BridgeErrorCode = "BRIDGE_PROVIDER_AUTH_REQUIRED"
	BridgeProviderTransport        BridgeErrorCode = "BRIDGE_PROVIDER_TRANSPORT"
	BridgeProviderHTTP             BridgeErrorCode = "BRIDGE_PROVIDER_HTTP"
	BridgeProviderInvalidResponse  BridgeErrorCode = "BRIDGE_PROVIDER_INVALID_RESPONSE"
	BridgeQuoteUnavailable         BridgeErrorCode = "BRIDGE_QUOTE_UNAVAILABLE"
	BridgeQuoteExpired             BridgeErrorCode = "BRIDGE_QUOTE_EXPIRED"
	BridgeQuoteMismatch            BridgeErrorCode = "BRIDGE_QUOTE_MISMATCH"
	BridgeBuildInvalid             BridgeErrorCode = "BRIDGE_BUILD_INVALID"
	BridgeLocalRPCRequired         BridgeErrorCode = "BRIDGE_LOCAL_RPC_REQUIRED"
	BridgeSourceRPCTransport       BridgeErrorCode = "BRIDGE_SOURCE_RPC_TRANSPORT"
	BridgeSourceRPCInvalidResponse BridgeErrorCode = "BRIDGE_SOURCE_RPC_INVALID_RESPONSE"
	BridgeLocalPlanInvalid         BridgeErrorCode = "BRIDGE_LOCAL_PLAN_INVALID"
	BridgeLocalBuildInvalid        BridgeErrorCode = "BRIDGE_LOCAL_BUILD_INVALID"
	BridgeStatusNotFound           BridgeErrorCode = "BRIDGE_STATUS_NOT_FOUND"
	BridgeTimeout                  BridgeErrorCode = "BRIDGE_TIMEOUT"
	BridgeAborted                  BridgeErrorCode = "BRIDGE_ABORTED"

	// Wire-style aliases are useful when applications share error maps with
	// the other SDKs.
	BRIDGE_INVALID_ARGUMENT            = BridgeInvalidArgument
	BRIDGE_UNSUPPORTED_ROUTE           = BridgeUnsupportedRoute
	BRIDGE_PROVIDER_AUTH_REQUIRED      = BridgeProviderAuthRequired
	BRIDGE_PROVIDER_TRANSPORT          = BridgeProviderTransport
	BRIDGE_PROVIDER_HTTP               = BridgeProviderHTTP
	BRIDGE_PROVIDER_INVALID_RESPONSE   = BridgeProviderInvalidResponse
	BRIDGE_QUOTE_UNAVAILABLE           = BridgeQuoteUnavailable
	BRIDGE_QUOTE_EXPIRED               = BridgeQuoteExpired
	BRIDGE_QUOTE_MISMATCH              = BridgeQuoteMismatch
	BRIDGE_BUILD_INVALID               = BridgeBuildInvalid
	BRIDGE_LOCAL_RPC_REQUIRED          = BridgeLocalRPCRequired
	BRIDGE_SOURCE_RPC_TRANSPORT        = BridgeSourceRPCTransport
	BRIDGE_SOURCE_RPC_INVALID_RESPONSE = BridgeSourceRPCInvalidResponse
	BRIDGE_LOCAL_PLAN_INVALID          = BridgeLocalPlanInvalid
	BRIDGE_LOCAL_BUILD_INVALID         = BridgeLocalBuildInvalid
	BRIDGE_STATUS_NOT_FOUND            = BridgeStatusNotFound
	BRIDGE_TIMEOUT                     = BridgeTimeout
	BRIDGE_ABORTED                     = BridgeAborted
)

var bridgeErrorMessages = map[BridgeErrorCode]string{
	BridgeInvalidArgument:          "Bridge request is invalid",
	BridgeUnsupportedRoute:         "Bridge route is unsupported",
	BridgeProviderAuthRequired:     "Bridge provider authentication is required",
	BridgeProviderTransport:        "Bridge provider transport failed",
	BridgeProviderHTTP:             "Bridge provider HTTP request failed",
	BridgeProviderInvalidResponse:  "Bridge provider response is invalid",
	BridgeQuoteUnavailable:         "Bridge quote is unavailable",
	BridgeQuoteExpired:             "Bridge quote is expired",
	BridgeQuoteMismatch:            "Bridge quote does not match the request",
	BridgeBuildInvalid:             "Bridge provider build is invalid",
	BridgeLocalRPCRequired:         "Bridge local source RPC is required",
	BridgeSourceRPCTransport:       "Bridge source RPC transport failed",
	BridgeSourceRPCInvalidResponse: "Bridge source RPC response is invalid",
	BridgeLocalPlanInvalid:         "Bridge local source-swap plan is invalid",
	BridgeLocalBuildInvalid:        "Bridge local unsigned build is invalid",
	BridgeStatusNotFound:           "Bridge status was not found",
	BridgeTimeout:                  "Bridge provider request timed out",
	BridgeAborted:                  "Bridge provider request was aborted",
}

// BridgeError is a secret-free, stable bridge error.  Status is zero when no
// provider HTTP status is applicable; it is never included in Error() so the
// human message remains identical across SDKs.
type BridgeError struct {
	Code   BridgeErrorCode
	Status int
	// Reason says why a local step refused, when the caller can do something about it. It is empty
	// for every other error. Only BridgeLocalPlanInvalid and BridgeLocalBuildInvalid have one:
	//
	//   - "refund-fees-too-high": the quote takes too much out of an order that is refunded. Ask
	//     for another quote.
	//   - "deadline-too-far": the quote may lock the tokens for more than a day. Ask for another
	//     quote.
	//   - "minimum-too-low": the quote lets the swap of the EURC give too little USDC. Ask for
	//     another quote.
	//   - "route-not-supported": the swap uses a program, or an account of the wallet, that the SDK
	//     does not allow. Prepare again.
	//   - "insufficient-balance": the wallet holds less EURC than the order takes, or no SOL at all.
	//   - "wallet-not-supported": the wallet is no plain account, or its EURC or USDC account is
	//     frozen, or has a delegate or a close authority.
	//   - "price-unavailable": the SDK found no fresh price. Set MinimumSourceUsdcAmount, or try
	//     again later.
	//   - "transaction-too-large": the swap uses more accounts than a transaction can name. Prepare
	//     again, or ask for a smaller amount.
	Reason string
}

// Error returns the fixed message of the code, and the reason when there is one.
func (e *BridgeError) Error() string {
	if e == nil {
		return "Bridge provider request failed"
	}
	if message, ok := bridgeErrorMessages[e.Code]; ok {
		if e.Reason != "" {
			return message + ": " + e.Reason
		}
		return message
	}
	return "Bridge provider request failed"
}

// BridgeErrorMessage returns the fixed public message for a bridge code.
func BridgeErrorMessage(code BridgeErrorCode) string { return bridgeErrorMessages[code] }

func bridgeError(code BridgeErrorCode) error { return &BridgeError{Code: code} }

func bridgeHTTPError(code BridgeErrorCode, status int) error {
	return &BridgeError{Code: code, Status: status}
}

func bridgeCode(err error) BridgeErrorCode {
	var bridgeErr *BridgeError
	if errors.As(err, &bridgeErr) && bridgeErr != nil {
		return bridgeErr.Code
	}
	return ""
}
