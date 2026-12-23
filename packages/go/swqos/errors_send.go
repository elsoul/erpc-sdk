package swqos

// Send errors.

import (
	"fmt"
	"time"
)

// SendKind names a send failure.
type SendKind int

// The send failures, in the order the Rust SDK lists them.
const (
	// SendConnectionLost means the connection was lost. HandedOff tells whether
	// every byte had been handed to QUIC before it was lost.
	SendConnectionLost SendKind = iota + 1
	// SendStreamStopped means the entry stopped the stream.
	SendStreamStopped
	// SendTimeout means no stream could be opened in time, as when the entry's
	// concurrent stream limit was full.
	SendTimeout
)

var sendKindNames = map[SendKind]string{
	SendConnectionLost: "connection_lost",
	SendStreamStopped:  "stream_stopped",
	SendTimeout:        "timeout",
}

// String returns the kind's name.
func (k SendKind) String() string { return sendKindNames[k] }

// SendError is a failure to hand a transaction to QUIC, or a refusal by the
// entry. Which fields are set depends on Kind.
type SendError struct {
	Kind   SendKind
	Region Region
	// HandedOff tells whether every byte was handed to QUIC first
	// (SendConnectionLost).
	HandedOff bool
	// Detail is the library message (SendConnectionLost).
	Detail string
	// Code is the stop code (SendStreamStopped).
	Code uint64
	// After is the time waited (SendTimeout).
	After time.Duration
}

// Error returns the failure and what to do next.
func (e *SendError) Error() string {
	var message string
	switch e.Kind {
	case SendConnectionLost:
		message = fmt.Sprintf("the connection to region %s was lost (%s)", e.Region, e.Detail)
	case SendStreamStopped:
		message = fmt.Sprintf("region %s stopped the stream with code %d", e.Region, e.Code)
	case SendTimeout:
		message = fmt.Sprintf("region %s had no free stream within %s", e.Region, e.After)
	default:
		message = "the send failed"
	}
	return withNextStep(message, e.NextStep())
}

// NextStep is one sentence on what to do next.
func (e *SendError) NextStep() string {
	switch {
	case e.Kind == SendTimeout, e.Kind == SendConnectionLost && !e.HandedOff:
		return "Nothing was handed off; sending the same bytes again is safe (the signature lands at most once)."
	case e.Kind == SendConnectionLost, e.Kind == SendStreamStopped:
		return "The bytes may have arrived; read the landing status before sending them again."
	default:
		return "Report this as an SDK bug with the message."
	}
}
