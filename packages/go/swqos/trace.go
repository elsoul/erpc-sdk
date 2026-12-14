package swqos

import (
	"sync"

	"github.com/quic-go/quic-go/qlog"
	"github.com/quic-go/quic-go/qlogwriter"
)

// connTrace listens to one connection's qlog events, the only public view
// quic-go gives of two things the SDK needs: the entry's HANDSHAKE_DONE, and
// which bytes of a stream the entry's QUIC stack has acknowledged. It is the
// qlogwriter.Trace passed as quic.Config.Tracer, and it records nothing else.
//
// The connection counts as accepted only when a 1-RTT packet carries
// HANDSHAKE_DONE. quic-go's own ConnectionStateHandshakeConfirmed is not used:
// it also fires when a 1-RTT acknowledgement arrives (RFC 9001 section 4.1.2),
// which an entry sends before it has decided to accept the identity.
type connTrace struct {
	confirmed     chan struct{}
	confirmedOnce sync.Once

	mu sync.Mutex
	// sent holds the stream frames of 1-RTT packets that were neither
	// acknowledged nor declared lost, by packet number.
	sent map[qlog.PacketNumber][]sentFrame
	// streams holds the streams whose outcome is still open.
	streams map[qlog.StreamID]*streamWatch
}

type sentFrame struct {
	stream         qlog.StreamID
	offset, length int64
	fin            bool
}

func newConnTrace() *connTrace {
	return &connTrace{
		confirmed: make(chan struct{}),
		sent:      map[qlog.PacketNumber][]sentFrame{},
		streams:   map[qlog.StreamID]*streamWatch{},
	}
}

// AddProducer implements qlogwriter.Trace. Every producer of the connection
// shares this recorder.
func (t *connTrace) AddProducer() qlogwriter.Recorder { return t }

// Close implements qlogwriter.Recorder.
func (t *connTrace) Close() error { return nil }

// RecordEvent implements qlogwriter.Recorder.
func (t *connTrace) RecordEvent(event qlogwriter.Event) {
	switch event := event.(type) {
	case qlog.PacketSent:
		t.packetSent(event)
	case qlog.PacketLost:
		t.mu.Lock()
		delete(t.sent, event.Header.PacketNumber)
		t.mu.Unlock()
	case qlog.PacketReceived:
		t.packetReceived(event)
	}
}

func (t *connTrace) packetSent(event qlog.PacketSent) {
	if event.Header.PacketType != qlog.PacketType1RTT {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, frame := range event.Frames {
		stream, ok := frame.Frame.(*qlog.StreamFrame)
		if !ok || t.streams[stream.StreamID] == nil {
			continue
		}
		t.sent[event.Header.PacketNumber] = append(t.sent[event.Header.PacketNumber],
			sentFrame{stream: stream.StreamID, offset: stream.Offset, length: stream.Length, fin: stream.Fin})
	}
}

// packetReceived confirms the connection on HANDSHAKE_DONE, then applies the
// STOP_SENDING frames of a packet before its ACK frames, so a stop that
// travels with the acknowledgement is reported.
func (t *connTrace) packetReceived(event qlog.PacketReceived) {
	if event.Header.PacketType != qlog.PacketType1RTT {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, frame := range event.Frames {
		if _, ok := frame.Frame.(*qlog.HandshakeDoneFrame); ok {
			t.confirmedOnce.Do(func() { close(t.confirmed) })
		}
		if stop, ok := frame.Frame.(*qlog.StopSendingFrame); ok {
			if watch := t.streams[stop.StreamID]; watch != nil {
				watch.finish(true, uint64(stop.ErrorCode))
				delete(t.streams, stop.StreamID)
			}
		}
	}
	for _, frame := range event.Frames {
		ack, ok := frame.Frame.(*qlog.AckFrame)
		if !ok {
			continue
		}
		for number, frames := range t.sent {
			if !acknowledges(ack, number) {
				continue
			}
			delete(t.sent, number)
			for _, sent := range frames {
				watch := t.streams[sent.stream]
				if watch == nil {
					continue
				}
				watch.acknowledge(sent)
				if watch.complete() {
					watch.finish(false, 0)
					delete(t.streams, sent.stream)
				}
			}
		}
	}
}

func acknowledges(ack *qlog.AckFrame, number qlog.PacketNumber) bool {
	for _, acked := range ack.AckRanges {
		if number >= acked.Smallest && number <= acked.Largest {
			return true
		}
	}
	return false
}

// watch starts following a stream of size bytes. It must run before the
// stream's first byte is written, or an early acknowledgement is missed.
func (t *connTrace) watch(stream qlog.StreamID, size int64) *streamWatch {
	watch := &streamWatch{size: size, done: make(chan struct{}), acked: map[int64]int64{}}
	t.mu.Lock()
	t.streams[stream] = watch
	t.mu.Unlock()
	return watch
}

// forget stops following a stream whose send failed.
func (t *connTrace) forget(stream qlog.StreamID) {
	t.mu.Lock()
	delete(t.streams, stream)
	t.mu.Unlock()
}

// streamWatch is the outcome of one stream: every byte and the end of the
// stream acknowledged, or the entry's STOP_SENDING. done closes at the first.
type streamWatch struct {
	size int64
	done chan struct{}

	// The fields below are guarded by the owning connTrace's mutex until done
	// is closed, and read only after it.
	acked    map[int64]int64 // offset -> length of acknowledged STREAM frames
	finAcked bool
	stopped  bool
	code     uint64
}

func (w *streamWatch) acknowledge(frame sentFrame) {
	if frame.length > w.acked[frame.offset] {
		w.acked[frame.offset] = frame.length
	}
	if frame.fin {
		w.finAcked = true
	}
}

// complete reports whether the acknowledged frames cover [0, size) and the
// end of the stream.
func (w *streamWatch) complete() bool {
	if !w.finAcked {
		return false
	}
	var reach int64
	for progressed := true; progressed && reach < w.size; {
		progressed = false
		for offset, length := range w.acked {
			if offset <= reach && offset+length > reach {
				reach, progressed = offset+length, true
			}
		}
	}
	return reach >= w.size
}

func (w *streamWatch) finish(stopped bool, code uint64) {
	w.stopped, w.code = stopped, code
	close(w.done)
}

// outcome reports how a finished watch ended; call it only after done
// closed.
func (w *streamWatch) outcome() (stopped bool, code uint64) {
	return w.stopped, w.code
}
