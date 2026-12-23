package swqos

// Sending a transaction, and the receipt for it.

import (
	"context"
	"errors"
	"net"
	"time"
)

// Send checks transaction and writes it to one stream on the first open
// connection, in configured order. Closed connections are re-opened first, in
// that order and within the identity's connection budget, only when none is
// open.
//
// Send returns once the bytes are handed to QUIC; Receipt.Acknowledged waits
// until whoever answered the connection has acknowledged them. A failed send
// is never retried automatically, to the same region or another.
//
// Send does not keep transaction after it returns. A canceled or expired ctx
// ends Send with the context's error; the other errors are a *CheckError (the
// bytes were refused before any stream was opened), a *SendError, or the
// *ConnectError of a failed re-open.
func (c *Client) Send(ctx context.Context, transaction []byte) (*Receipt, error) {
	checked, err := CheckTransaction(transaction)
	if err != nil {
		return nil, err
	}
	region, live, err := c.usableConnection(ctx)
	if err != nil {
		return nil, err
	}
	sendCtx, cancel := context.WithTimeout(ctx, c.sendTimeout)
	defer cancel()
	deadline, _ := sendCtx.Deadline()
	stream, err := live.conn.OpenUniStreamSync(sendCtx)
	if err != nil {
		return nil, c.sendFailure(ctx, region, err)
	}
	watch := live.trace.watch(stream.StreamID(), int64(len(transaction)))
	abandon := func(err error) (*Receipt, error) {
		stream.CancelWrite(0)
		live.trace.forget(stream.StreamID())
		return nil, c.sendFailure(ctx, region, err)
	}
	_ = stream.SetWriteDeadline(deadline)
	if _, err := stream.Write(transaction); err != nil {
		return abandon(err)
	}
	if err := stream.Close(); err != nil {
		return abandon(err)
	}
	return &Receipt{
		transaction: checked,
		region:      region,
		handedOffAt: time.Now(),
		connection:  live.conn.Context(),
		watch:       watch,
	}, nil
}

// sendFailure is the error for a stream operation that failed before the
// bytes were handed to QUIC.
func (c *Client) sendFailure(ctx context.Context, region Region, err error) error {
	var network net.Error
	switch code, stopped := stoppedBy(err); {
	case ctx.Err() != nil:
		return ctx.Err()
	case stopped:
		return &SendError{Kind: SendStreamStopped, Region: region, Code: code}
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &network) && network.Timeout():
		return &SendError{Kind: SendTimeout, Region: region, After: c.sendTimeout}
	}
	return &SendError{Kind: SendConnectionLost, Region: region, Detail: peerText(err.Error())}
}

// usableConnection returns the first open connection in send order. Only when
// none is open are the closed ones re-opened. A send that waited while another
// re-open finished and failed returns that error without re-opening.
func (c *Client) usableConnection(ctx context.Context) (Region, *liveConn, error) {
	seen := c.reopened.finishedCount()
	if region, live := c.firstOpen(); live != nil {
		return region, live, nil
	}
	select {
	case c.reopen <- struct{}{}:
	case <-ctx.Done():
		return "", nil, ctx.Err()
	}
	defer func() { <-c.reopen }()
	if region, live := c.firstOpen(); live != nil {
		return region, live, nil
	}
	if err := c.reopened.failureSince(seen); err != nil {
		return "", nil, err
	}
	region, live, err := c.reopenClosed(ctx)
	if err == nil || !isContextOrClosed(ctx, err) {
		c.reopened.record(err)
	}
	return region, live, err
}

func (c *Client) firstOpen() (Region, *liveConn) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, slot := range c.slots {
		if slot.live != nil && slot.live.open() {
			return slot.target.region, slot.live
		}
	}
	return "", nil
}

// Receipt is what Send handed to QUIC.
type Receipt struct {
	transaction CheckedTransaction
	region      Region
	handedOffAt time.Time
	// connection ends when the QUIC connection does, with its close as cause.
	connection context.Context
	watch      *streamWatch
}

// Signature returns the first signature (the transaction id) in base58.
func (r *Receipt) Signature() string { return r.transaction.Signature() }

// Region returns the region the stream was written to.
func (r *Receipt) Region() Region { return r.region }

// Size returns the number of bytes written.
func (r *Receipt) Size() int { return r.transaction.Size() }

// HandedOffAt returns when the bytes were handed to QUIC.
func (r *Receipt) HandedOffAt() time.Time { return r.handedOffAt }

// Transaction returns what the pre-send check read.
func (r *Receipt) Transaction() CheckedTransaction { return r.transaction }

// Acknowledged waits until the QUIC stack of whoever answered the connection
// has acknowledged every byte. It does not show that the provider's entry
// received or forwarded the transaction, or that the transaction landed. This
// costs about one round trip plus the peer's ACK delay.
//
// It returns a *SendError when the entry stopped the stream (SendStreamStopped,
// with the stop code, if the stop arrives no later than the acknowledgement)
// or the connection was lost first (SendConnectionLost, HandedOff true), and
// ctx's error when ctx ends first.
func (r *Receipt) Acknowledged(ctx context.Context) error {
	select {
	case <-r.watch.done:
		return r.outcome()
	case <-r.connection.Done():
		// An acknowledgement that arrived before the close still counts.
		select {
		case <-r.watch.done:
			return r.outcome()
		default:
		}
		return &SendError{
			Kind:      SendConnectionLost,
			Region:    r.region,
			HandedOff: true,
			Detail:    peerText(context.Cause(r.connection).Error()),
		}
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (r *Receipt) outcome() error {
	if stopped, code := r.watch.outcome(); stopped {
		return &SendError{Kind: SendStreamStopped, Region: r.region, Code: code}
	}
	return nil
}
