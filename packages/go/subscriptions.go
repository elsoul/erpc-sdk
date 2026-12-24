package erpc

// WebSocket subscriptions as a caller uses them.

import (
	"context"
	"encoding/json"
)

// Subscription is an active JSON-RPC subscription.
type Subscription struct {
	ID            json.RawMessage
	notifications <-chan json.RawMessage
	feed          *subscriptionFeed
}

// Next waits for a notification and decodes it into result. The client holds up to 256
// notifications that Next has not returned. It drops new ones while it holds that many.
//
// After the last one, Next returns an *Error of the kind ErrorTransport. If the
// subscription ended normally, errors.Is(err, io.EOF) is true for that error: after
// Unsubscribe, after Close of the client, and after the result that SignatureSubscribe
// waits for. Otherwise it is false, for example if the connection was lost.
func (s *Subscription) Next(ctx context.Context, result any) error {
	select {
	case value, ok := <-s.notifications:
		if !ok {
			return s.feed.end.Load()
		}
		if err := json.Unmarshal(value, result); err != nil {
			return sdkError(ErrorInvalidResponse, "ERPC returned an unexpected result shape")
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Unsubscribe ends the subscription. It returns true and sends nothing if the
// subscription has ended before, or if another one of this client has the same ID. If ctx
// ends before the node answers, it returns the error of ctx, and the subscription still ends
// if the node then confirms it.
func (s *Subscription) Unsubscribe(ctx context.Context) (bool, error) {
	var id any
	if err := json.Unmarshal(s.ID, &id); err != nil {
		return false, sdkError(ErrorInvalidResponse, "invalid subscription id")
	}
	var result bool
	err := s.feed.transport.send(ctx, s.feed.unsubscribeMethod, []any{id}, &result, wsPending{ends: s.feed})
	if err == errSubscriptionEnded || (err != nil || !result) && s.feed.end.Load() == errSubscriptionEnded {
		return true, nil // It ended before the node read the request.
	}
	return result, err
}

// SolanaSubscriptions subscribes on Solana. Its calls share one WebSocket connection, which
// the first one opens.
type SolanaSubscriptions struct{ transport *webSocketTransport }

// Endpoint returns the public WebSocket endpoint without credentials, query, or fragment.
func (c *SolanaSubscriptions) Endpoint() string { return c.transport.endpoint() }

// AccountSubscribe subscribes to the changes of an account.
// Options, in order: config.
func (c *SolanaSubscriptions) AccountSubscribe(ctx context.Context, address string, options ...any) (*Subscription, error) {
	return c.RawSubscribe(ctx, "accountSubscribe", append([]any{address}, options...), "accountUnsubscribe")
}

// TransactionSubscribe subscribes to the transactions that match a filter.
// Options, in order: config.
func (c *SolanaSubscriptions) TransactionSubscribe(ctx context.Context, filter any, options ...any) (*Subscription, error) {
	return c.RawSubscribe(ctx, "transactionSubscribe", append([]any{filter}, options...), "transactionUnsubscribe")
}

// RawSubscribe starts any subscription. Unsubscribe then calls unsubscribeMethod.
func (c *SolanaSubscriptions) RawSubscribe(ctx context.Context, method string, params any, unsubscribeMethod string) (*Subscription, error) {
	return c.transport.subscribe(ctx, method, params, unsubscribeMethod, nil)
}

// Raw sends any request over the WebSocket connection, and decodes its result into result.
func (c *SolanaSubscriptions) Raw(ctx context.Context, method string, params, result any) error {
	return c.transport.request(ctx, method, params, result)
}

func (c *SolanaSubscriptions) close() error { return c.transport.close() }

// EthereumSubscriptions subscribes on Ethereum, Base, or Avalanche. Its calls share one
// WebSocket connection, which the first one opens.
type EthereumSubscriptions struct{ transport *webSocketTransport }

// Endpoint returns the public WebSocket endpoint without credentials, query, or fragment.
func (c *EthereumSubscriptions) Endpoint() string { return c.transport.endpoint() }

// Subscribe calls eth_subscribe, for example with "newHeads", or with "logs" and a filter.
func (c *EthereumSubscriptions) Subscribe(ctx context.Context, subscription string, options ...any) (*Subscription, error) {
	return c.transport.subscribe(ctx, "eth_subscribe", append([]any{subscription}, options...), "eth_unsubscribe", nil)
}

// Raw sends any request over the WebSocket connection, and decodes its result into result.
func (c *EthereumSubscriptions) Raw(ctx context.Context, method string, params, result any) error {
	return c.transport.request(ctx, method, params, result)
}

func (c *EthereumSubscriptions) close() error { return c.transport.close() }
