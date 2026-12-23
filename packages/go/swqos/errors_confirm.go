package swqos

// Errors of a landing read.

import "fmt"

// ConfirmKind names a failure to read the landing status.
type ConfirmKind int

// The landing-read failures, in the order the Rust SDK lists them, then the
// one only the Go SDK has.
const (
	// ConfirmRPC means the RPC request failed. Cause is the error the root
	// erpc package returned.
	ConfirmRPC ConfirmKind = iota + 1
	// ConfirmUnexpectedResponse means the RPC returned a shape the SDK does not
	// understand.
	ConfirmUnexpectedResponse
	// ConfirmInvalidOption means ConfirmOptions has a value the SDK does not
	// accept. This kind is only in the Go SDK; the Rust, TypeScript and
	// Python SDKs have no such kind.
	ConfirmInvalidOption
)

var confirmKindNames = map[ConfirmKind]string{
	ConfirmRPC:                "rpc",
	ConfirmUnexpectedResponse: "unexpected_response",
	ConfirmInvalidOption:      "invalid_option",
}

// String returns the kind's name.
func (k ConfirmKind) String() string { return confirmKindNames[k] }

// ConfirmError is a failure to read whether a transaction landed. Which fields
// are set depends on Kind.
type ConfirmError struct {
	Kind ConfirmKind
	// Method is the RPC method whose result was not understood
	// (ConfirmUnexpectedResponse).
	Method string
	// Option names the ConfirmOptions field at fault (ConfirmInvalidOption).
	Option string
	// Cause is the error of the failed RPC request (ConfirmRPC).
	Cause error
}

// Error returns the failure and what to do next.
func (e *ConfirmError) Error() string {
	var message string
	switch e.Kind {
	case ConfirmRPC:
		message = fmt.Sprintf("the landing status could not be read: %v", e.Cause)
	case ConfirmUnexpectedResponse:
		message = fmt.Sprintf("the RPC returned an unexpected %s result", e.Method)
	case ConfirmInvalidOption:
		message = fmt.Sprintf("the option %s is not valid", e.Option)
	default:
		message = "the landing status could not be read"
	}
	return withNextStep(message, e.NextStep())
}

// Unwrap returns the error of the failed RPC request (ConfirmRPC).
func (e *ConfirmError) Unwrap() error { return e.Cause }

// NextStep is one sentence on what to do next.
func (e *ConfirmError) NextStep() string {
	switch e.Kind {
	case ConfirmRPC:
		return "Check the RPC endpoint and API key, then read the status again."
	case ConfirmUnexpectedResponse:
		return "Check that the endpoint is a Solana JSON-RPC endpoint."
	case ConfirmInvalidOption:
		return "Fix the option the message names."
	default:
		return "Report this as an SDK bug with the message."
	}
}
