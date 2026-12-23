package swqos

// Connection errors.

import (
	"fmt"
	"time"
)

// ConnectKind names a connection failure.
type ConnectKind int

// The connection failures, in the order the Rust SDK lists them.
const (
	// ConnectNotAllowlisted means the entry closed the connection because the
	// identity is not registered.
	ConnectNotAllowlisted ConnectKind = iota + 1
	// ConnectRejected means the entry closed the connection for another reason.
	ConnectRejected
	// ConnectAlpnMismatch means the entry does not speak the expected
	// application protocol.
	ConnectAlpnMismatch
	// ConnectTimeout means the entry did not confirm the handshake in time.
	ConnectTimeout
	// ConnectUnreachable means the entry could not be reached.
	ConnectUnreachable
	// ConnectBudgetExhausted means the per-identity connection budget is used
	// up.
	ConnectBudgetExhausted
	// ConnectServerAuthenticationFailed means this client's TLS checks refused
	// the entry: its handshake signature does not match the certificate it
	// presented, or the certificate could not be read.
	ConnectServerAuthenticationFailed
	// ConnectReopenCancelled means a re-open of the region was dropped before
	// its handshake finished.
	ConnectReopenCancelled
)

var connectKindNames = map[ConnectKind]string{
	ConnectNotAllowlisted:             "not_allowlisted",
	ConnectRejected:                   "rejected",
	ConnectAlpnMismatch:               "alpn_mismatch",
	ConnectTimeout:                    "timeout",
	ConnectUnreachable:                "unreachable",
	ConnectBudgetExhausted:            "connect_budget_exhausted",
	ConnectServerAuthenticationFailed: "server_authentication_failed",
	ConnectReopenCancelled:            "reopen_cancelled",
}

// String returns the kind's name.
func (k ConnectKind) String() string { return connectKindNames[k] }

// ConnectError is a connection failure. Which fields are set depends on Kind.
type ConnectError struct {
	Kind ConnectKind
	// Region is the entry's region. It is empty for ConnectBudgetExhausted.
	Region Region
	// Identity is the identity public key (ConnectNotAllowlisted).
	Identity string
	// Reason is the entry's text, escaped and cut to 256 characters
	// (ConnectNotAllowlisted, ConnectRejected, ConnectServerAuthenticationFailed).
	Reason string
	// Code is the QUIC error code, 0x100 plus the alert for TLS alerts
	// (ConnectRejected).
	Code uint64
	// After is the time waited (ConnectTimeout).
	After time.Duration
	// Detail is the library message (ConnectUnreachable).
	Detail string
	// RetryAfter is the time until the oldest counted connection leaves the
	// window (ConnectBudgetExhausted).
	RetryAfter time.Duration
}

// message is the SDK's sentence for the failure, without the next step and
// without the entry's own text for ConnectNotAllowlisted.
func (e *ConnectError) message() string {
	switch e.Kind {
	case ConnectNotAllowlisted:
		return fmt.Sprintf("region %s rejected identity %s: this public key is not registered for SWQoS Premium in that region", e.Region, e.Identity)
	case ConnectRejected:
		return fmt.Sprintf("region %s closed the connection (code %#x): %s", e.Region, e.Code, e.Reason)
	case ConnectAlpnMismatch:
		return fmt.Sprintf("region %s does not accept the application protocol", e.Region)
	case ConnectTimeout:
		return fmt.Sprintf("region %s did not confirm the handshake within %s", e.Region, e.After)
	case ConnectUnreachable:
		return fmt.Sprintf("region %s could not be reached: %s", e.Region, e.Detail)
	case ConnectBudgetExhausted:
		return fmt.Sprintf("the connection budget for this identity is used up; retry after %s", e.RetryAfter)
	case ConnectServerAuthenticationFailed:
		return fmt.Sprintf("region %s failed this client's TLS checks: %s", e.Region, e.Reason)
	case ConnectReopenCancelled:
		return fmt.Sprintf("the re-open of region %s was dropped before its handshake finished", e.Region)
	default:
		return "the connection failed"
	}
}

// entryDetail is what the entry said, as the last part of Error: the text
// for ConnectNotAllowlisted, and nothing for the others (their messages
// already carry theirs).
func (e *ConnectError) entryDetail() string {
	if e.Kind == ConnectNotAllowlisted {
		return " Detail from the entry: " + e.Reason
	}
	return ""
}

// messageWithDetail is the SDK's sentence with the entry's own text kept,
// without the next step.
func (e *ConnectError) messageWithDetail() string {
	if detail := e.entryDetail(); detail != "" {
		return e.message() + "." + detail
	}
	return e.message()
}

// Error returns the SDK's sentence, what to do next, and for
// ConnectNotAllowlisted the entry's own text last.
func (e *ConnectError) Error() string {
	return withNextStep(e.message(), e.NextStep()) + e.entryDetail()
}

// NextStep is one sentence on what to do next.
func (e *ConnectError) NextStep() string {
	switch e.Kind {
	case ConnectNotAllowlisted:
		return "Register this identity's public key for the region at https://dashboard.erpc.global/en/user/swqos; registration takes about 30 seconds to reach the entries."
	case ConnectRejected:
		return "Read the reason; if it persists, try another region and report the code."
	case ConnectAlpnMismatch:
		return "Check that the address is an SWQoS Premium QUIC entry, not another service."
	case ConnectTimeout, ConnectUnreachable:
		return "Check UDP egress to the entry, then try again or pick another region."
	case ConnectBudgetExhausted:
		return "Wait for `RetryAfter`; other processes using the same identity count against the same limit."
	case ConnectServerAuthenticationFailed:
		return "Do not send through this address: whoever answered could not prove it holds the key it presented. Check the address and the network path."
	case ConnectReopenCancelled:
		return "Let a send run for at least the connect timeout; the region is tried again one second after the dropped re-open."
	default:
		return "Report this as an SDK bug with the message."
	}
}
