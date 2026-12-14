package swqos

import (
	"testing"
	"time"

	"github.com/quic-go/quic-go/qlog"
)

func TestAnEntryThatNeverSendsHandshakeDoneIsNotAccepted(t *testing.T) {
	// quic-go's server always sends HANDSHAKE_DONE with its first 1-RTT
	// packet and the ciphertext cannot be told apart on the wire, so no entry
	// built on it can leave HANDSHAKE_DONE out. The events are fed to the
	// trace as the client's quic-go emits them for an entry that does.
	trace := newConnTrace()
	oneRTT := func(number qlog.PacketNumber, frames ...any) qlog.PacketReceived {
		received := qlog.PacketReceived{Header: qlog.PacketHeader{PacketType: qlog.PacketType1RTT, PacketNumber: number}}
		for _, frame := range frames {
			received.Frames = append(received.Frames, qlog.Frame{Frame: frame})
		}
		return received
	}
	accepted := func() bool {
		select {
		case <-trace.confirmed:
			return true
		case <-time.After(10 * time.Millisecond):
			return false
		}
	}

	// A 1-RTT acknowledgement confirms quic-go's handshake (RFC 9001 section
	// 4.1.2) and quic-go says so, but the entry has not accepted the identity.
	trace.RecordEvent(oneRTT(1, &qlog.AckFrame{AckRanges: []qlog.AckRange{{Smallest: 0, Largest: 0}}}))
	trace.RecordEvent(qlog.ConnectionStateUpdated{State: qlog.ConnectionStateHandshakeConfirmed})
	if accepted() {
		t.Fatal("the connection counts as accepted before the entry sent HANDSHAKE_DONE")
	}

	trace.RecordEvent(oneRTT(2, &qlog.HandshakeDoneFrame{}))
	if !accepted() {
		t.Fatal("the connection does not count as accepted after HANDSHAKE_DONE")
	}
}
