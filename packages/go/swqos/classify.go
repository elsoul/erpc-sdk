package swqos

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/quic-go/quic-go"
)

const (
	// noApplicationProtocol is the QUIC error code of the TLS
	// no_application_protocol alert (0x100 + 120).
	noApplicationProtocol = 0x100 + 120
	// firstTLSAlert and lastTLSAlert bound the QUIC error codes that carry a TLS
	// alert (0x100 + alert).
	firstTLSAlert = 0x100
	lastTLSAlert  = 0x1ff
)

// classifyConnect sorts a connection that failed or was closed into a
// *ConnectError: the application-protocol alert, a TLS failure raised by this
// client, an allowlist reason, then everything else with its code and reason.
// identity is this client's public key in base58 and connectTimeout the time
// the connect was given.
func classifyConnect(region Region, identity string, connectTimeout time.Duration, err error) *ConnectError {
	var (
		transport *quic.TransportError
		closed    *quic.ApplicationError
		idle      *quic.IdleTimeoutError
		handshake *quic.HandshakeTimeoutError
	)
	var code uint64
	var reason string
	var raisedHere bool
	switch {
	case errors.As(err, &transport):
		code, reason, raisedHere = uint64(transport.ErrorCode), transport.ErrorMessage, !transport.Remote
		if raisedHere && reason == "" {
			reason = transport.Error()
		}
	case errors.As(err, &closed) && closed.Remote:
		code, reason = uint64(closed.ErrorCode), closed.ErrorMessage
	case errors.As(err, &idle), errors.As(err, &handshake), errors.Is(err, context.DeadlineExceeded):
		return &ConnectError{Kind: ConnectTimeout, Region: region, After: connectTimeout}
	default:
		return &ConnectError{Kind: ConnectUnreachable, Region: region, Detail: peerText(err.Error())}
	}
	if code == noApplicationProtocol {
		return &ConnectError{Kind: ConnectAlpnMismatch, Region: region}
	}
	lowered := strings.ToLower(reason)
	reason = peerText(reason)
	if raisedHere && code >= firstTLSAlert && code <= lastTLSAlert {
		return &ConnectError{Kind: ConnectServerAuthenticationFailed, Region: region, Reason: reason}
	}
	if strings.Contains(lowered, "whitelist") || strings.Contains(lowered, "allowlist") {
		return &ConnectError{Kind: ConnectNotAllowlisted, Region: region, Identity: identity, Reason: reason}
	}
	return &ConnectError{Kind: ConnectRejected, Region: region, Code: code, Reason: reason}
}
