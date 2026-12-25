package erpc

// A refusal of a local build that the caller can do something about.

import "errors"

// localRefusal says why. The step that ends with it adds its own code.
type localRefusal string

const (
	localRefundFeesTooHigh   localRefusal = "refund-fees-too-high"
	localDeadlineTooFar      localRefusal = "deadline-too-far"
	localMinimumTooLow       localRefusal = "minimum-too-low"
	localRouteNotSupported   localRefusal = "route-not-supported"
	localInsufficientBalance localRefusal = "insufficient-balance"
	localWalletNotSupported  localRefusal = "wallet-not-supported"
	localPriceUnavailable    localRefusal = "price-unavailable"
	localTransactionTooLarge localRefusal = "transaction-too-large"
)

func (r localRefusal) Error() string { return string(r) }

// localStepError is the error that ends a step: the code of the step, and the reason of a refusal.
func localStepError(err error, code BridgeErrorCode) error {
	var refusal localRefusal
	errors.As(err, &refusal)
	return &BridgeError{Code: code, Reason: string(refusal)}
}
