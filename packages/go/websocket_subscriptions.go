package erpc

// The subscriptions of a WebSocket connection.

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"sync/atomic"

	"github.com/gorilla/websocket"
)

const (
	// subscriptionBuffer is how many notifications of one subscription wait to be read.
	subscriptionBuffer = 256
	// earlyBuffer is how many notifications of a connection stay while a subscription waits
	// for its ID.
	earlyBuffer = 16 * subscriptionBuffer
)

// errSubscriptionEnded is the error of Next after a normal end. A lost connection gives
// another error with the same text.
var errSubscriptionEnded = newSubscriptionEnd()

func newSubscriptionEnd() *Error {
	return &Error{Kind: ErrorTransport, Message: "ERPC WebSocket notification stream closed"}
}

// subscriptionFeed is a subscription as its transport knows it.
type subscriptionFeed struct {
	transport         *webSocketTransport
	unsubscribeMethod string
	key               string // the ID
	notifications     chan json.RawMessage
	// isLast, if set, tells whether the node ends the subscription with a notification.
	isLast func(json.RawMessage) bool
	// leaving tells whether the program has asked for the end. The mu of the transport guards it.
	leaving bool
	// end is nil until the subscription ends, and then the error of Next.
	end atomic.Pointer[Error]
}

// earlyNotification is a notification that arrived while a subscription waited for its ID.
type earlyNotification struct {
	number uint64 // in the order of arrival
	key    string // the ID of its subscription
	value  json.RawMessage
}

func (t *webSocketTransport) subscribe(ctx context.Context, method string, params any, unsubscribeMethod string, isLast func(json.RawMessage) bool) (*Subscription, error) {
	feed := &subscriptionFeed{
		transport: t, unsubscribeMethod: unsubscribeMethod, isLast: isLast,
		notifications: make(chan json.RawMessage, subscriptionBuffer),
	}
	var id json.RawMessage
	if err := t.send(ctx, method, params, &id, wsPending{starts: feed}); err != nil {
		t.end(feed)
		return nil, err
	}
	return &Subscription{ID: id, notifications: feed.notifications, feed: feed}, nil
}

// register starts a feed with the notifications for its ID that arrived after its request.
// The caller holds t.mu.
func (t *webSocketTransport) register(key string, feed *subscriptionFeed, after uint64) {
	feed.key = key
	if t.feeds[key] == nil {
		t.feeds[key] = make(map[*subscriptionFeed]bool)
	}
	t.feeds[key][feed] = true
	for _, early := range t.early {
		if early.number > after && early.key == key {
			t.deliver(feed, early.value)
		}
	}
}

// notify gives a notification to the feeds with its ID. While a subscription waits for its
// own ID, it also keeps the notification, because the two can be the same.
func (t *webSocketTransport) notify(conn *websocket.Conn, key string, value json.RawMessage) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.conn != conn {
		return // It arrived before Close, and the next connection uses the IDs again.
	}
	for feed := range t.feeds[key] {
		t.deliver(feed, value)
	}
	if t.starting == 0 {
		t.early = nil
		return
	}
	if len(t.early) == earlyBuffer {
		t.early = slices.Delete(t.early, 0, earlyBuffer/2) // the oldest ones
	}
	t.arrived++
	t.early = append(t.early, earlyNotification{t.arrived, key, value})
}

// deliver gives a notification to a feed that has not ended. The caller holds t.mu.
func (t *webSocketTransport) deliver(feed *subscriptionFeed, value json.RawMessage) {
	if feed.end.Load() != nil {
		return
	}
	select {
	case feed.notifications <- value:
	default:
	}
	if feed.isLast != nil && feed.isLast(value) {
		t.remove(feed, errSubscriptionEnded)
	}
}

// remove ends a feed. Next returns end after the notifications that arrived. The caller
// holds t.mu.
func (t *webSocketTransport) remove(feed *subscriptionFeed, end *Error) {
	if feed.end.Swap(end) != nil {
		return
	}
	equal := t.feeds[feed.key]
	delete(equal, feed)
	if len(equal) == 0 {
		delete(t.feeds, feed.key)
	}
	close(feed.notifications)
}

// stop ends the feeds with an ID that the node has ended. One of them may have started after
// the request to end another one, and would wait forever. The caller holds t.mu.
func (t *webSocketTransport) stop(key string) {
	delete(t.abandoned, key)
	for feed := range t.feeds[key] {
		end := newSubscriptionEnd()
		if feed.leaving {
			end = errSubscriptionEnded
		}
		t.remove(feed, end)
	}
}

// end ends the feed of a call that failed, if the ID arrived at the same time.
func (t *webSocketTransport) end(feed *subscriptionFeed) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.feeds[feed.key][feed] {
		t.remove(feed, errSubscriptionEnded)
		t.abandon(feed.key, feed.unsubscribeMethod)
	}
}

// abandon notes a subscription that the node has and the program does not have. The caller
// holds t.mu.
func (t *webSocketTransport) abandon(key, unsubscribeMethod string) {
	if t.abandoned == nil {
		t.abandoned = make(map[string]string)
	}
	t.abandoned[key] = unsubscribeMethod
	t.endAbandoned()
}

// endAbandoned asks the node to end the abandoned subscriptions, and does not wait for the
// answers. While a subscription waits for its ID, they stay, because it can be equal to one
// of them, and the node would end both. The caller holds t.mu.
func (t *webSocketTransport) endAbandoned() {
	if len(t.abandoned) == 0 {
		return
	}
	go func() { // The loop that reads must not wait for writeMu.
		t.writeMu.Lock()
		defer t.writeMu.Unlock()
		t.mu.Lock()
		conn := t.conn
		var leftover map[string]string
		if t.starting == 0 {
			leftover, t.abandoned = t.abandoned, nil
			maps.DeleteFunc(leftover, func(key, _ string) bool { return t.feeds[key] != nil })
		}
		t.mu.Unlock()
		// A subscription that begins to wait from here on is requested after these requests.
		for key, method := range leftover {
			_ = conn.WriteJSON(wireRequest{JSONRPC: "2.0", ID: t.nextID.Add(1), Method: method, Params: []any{json.RawMessage(key)}})
		}
	}()
}

// leave notes that the program asks for the end. It ends the feed without a request if
// another one uses its ID, because the node would end both. It returns whether the feed has
// ended. The caller holds t.mu.
func (t *webSocketTransport) leave(feed *subscriptionFeed) bool {
	feed.leaving = true
	if equal := t.feeds[feed.key]; equal[feed] && len(equal) > 1 {
		t.remove(feed, errSubscriptionEnded)
	}
	return feed.end.Load() != nil
}
