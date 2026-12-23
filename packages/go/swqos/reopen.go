package swqos

// Re-opening closed connections within the connection budget.

import (
	"context"
	"errors"
	"slices"
	"sync"
	"time"
)

// reopenFailureMemory is how long a region whose re-open failed is not
// re-opened again.
const reopenFailureMemory = time.Second

// reopenFailure is a failed re-open of one region and when it failed.
type reopenFailure struct {
	at  time.Time
	err *ConnectError
}

// lastReopen is the latest finished re-open of the closed connections.
type lastReopen struct {
	mu sync.Mutex
	// finished counts the re-opens finished so far.
	finished uint64
	// failure is the error the latest one returned; nil when it opened a
	// connection or the connection budget refused it.
	failure *ConnectError
}

// finishedCount is the number of re-opens finished so far.
func (l *lastReopen) finishedCount() uint64 {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.finished
}

// record counts a finished re-open and keeps the error it returned, unless
// the connection budget refused it.
func (l *lastReopen) record(err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.finished++
	l.failure = nil
	var connectError *ConnectError
	if errors.As(err, &connectError) && connectError.Kind != ConnectBudgetExhausted {
		l.failure = connectError
	}
}

// failureSince is the error a send that saw seen re-opens finished gets
// instead of re-opening: the kept error of a re-open that finished since. It
// is nil when none finished since or the latest did not fail.
func (l *lastReopen) failureSince(seen uint64) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.failure == nil || l.finished == seen {
		return nil
	}
	return l.failure
}

// reopenClosed re-opens the closed connections in send order, within the
// connection budget, until one opens. A region whose re-open failed within
// reopenFailureMemory is skipped and its error kept; a refusal by the
// connection budget is not kept, and a re-open that ended with the caller's
// context is kept as ConnectReopenCancelled. When none opens, the first
// region's error is returned.
func (c *Client) reopenClosed(ctx context.Context) (Region, *liveConn, error) {
	c.mu.Lock()
	closed, slots := c.closed, slices.Clone(c.slots)
	c.mu.Unlock()
	if closed {
		return "", nil, errClientClosed
	}
	var firstError error
	for _, slot := range slots {
		if remembered := c.recentReopenFailure(slot); remembered != nil {
			if firstError == nil {
				firstError = remembered
			}
			continue
		}
		live, err := c.reopenSlot(ctx, slot)
		if err != nil {
			if isContextOrClosed(ctx, err) {
				return "", nil, err
			}
			if firstError == nil {
				firstError = err
			}
			continue
		}
		c.mu.Lock()
		if c.closed {
			c.mu.Unlock()
			live.close("closed by client")
			return "", nil, errClientClosed
		}
		replaced := slot.live
		slot.live = live
		c.mu.Unlock()
		if replaced != nil {
			replaced.close("replaced")
		}
		return slot.target.region, live, nil
	}
	if firstError == nil {
		firstError = &ConnectError{Kind: ConnectBudgetExhausted}
	}
	return "", nil, firstError
}

// reopenSlot opens one connection for slot and keeps how it went: a failure
// is remembered for reopenFailureMemory, except a refusal by the connection
// budget. When the attempt ends with the caller's context, the connection
// budget it spent is not spent on the region again within the same span, so
// ConnectReopenCancelled is what the region remembers.
func (c *Client) reopenSlot(ctx context.Context, slot *slot) (*liveConn, error) {
	live, err := c.connectOne(ctx, slot.target)
	var connectError *ConnectError
	switch {
	case err == nil:
		c.rememberReopenFailure(slot, nil)
	case isContextOrClosed(ctx, err):
		c.rememberReopenFailure(slot, &ConnectError{Kind: ConnectReopenCancelled, Region: slot.target.region})
	case errors.As(err, &connectError) && connectError.Kind != ConnectBudgetExhausted:
		c.rememberReopenFailure(slot, connectError)
	}
	return live, err
}

func (c *Client) rememberReopenFailure(slot *slot, failure *ConnectError) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if failure == nil {
		slot.reopenFailure = nil
		return
	}
	slot.reopenFailure = &reopenFailure{at: time.Now(), err: failure}
}

// recentReopenFailure is the error of the last re-open of slot, when it
// failed within reopenFailureMemory.
func (c *Client) recentReopenFailure(slot *slot) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if failure := slot.reopenFailure; failure != nil && time.Since(failure.at) < reopenFailureMemory {
		return failure.err
	}
	return nil
}
