package erpc

// WebSocket subscriptions as a caller uses them.

import (
	"context"
	"encoding/json"
	"sync/atomic"
)

// Subscription is an active JSON-RPC subscription.
type Subscription struct {
	ID                json.RawMessage
	transport         *webSocketTransport
	unsubscribeMethod string
	notifications     <-chan json.RawMessage
	closed            atomic.Bool
}

func (s *Subscription) Next(ctx context.Context, result any) error {
	select {
	case value, ok := <-s.notifications:
		if !ok {
			return sdkError(ErrorTransport, "ERPC WebSocket notification stream closed")
		}
		if err := json.Unmarshal(value, result); err != nil {
			return sdkError(ErrorInvalidResponse, "ERPC returned an unexpected result shape")
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Unsubscribe is idempotent after a successful server response.
func (s *Subscription) Unsubscribe(ctx context.Context) (bool, error) {
	if s.closed.Load() {
		return true, nil
	}
	var result bool
	var id any
	if err := json.Unmarshal(s.ID, &id); err != nil {
		return false, sdkError(ErrorInvalidResponse, "invalid subscription id")
	}
	if err := s.transport.request(ctx, s.unsubscribeMethod, []any{id}, &result); err != nil {
		return false, err
	}
	if result {
		s.closed.Store(true)
		s.transport.unregister(s.ID)
	}
	return result, nil
}

type SolanaSubscriptions struct{ transport *webSocketTransport }

func (c *SolanaSubscriptions) Endpoint() string { return c.transport.endpoint() }

func (c *SolanaSubscriptions) AccountSubscribe(ctx context.Context, address string, options ...any) (*Subscription, error) {
	return c.RawSubscribe(ctx, "accountSubscribe", append([]any{address}, options...), "accountUnsubscribe")
}

func (c *SolanaSubscriptions) TransactionSubscribe(ctx context.Context, filter any, options ...any) (*Subscription, error) {
	return c.RawSubscribe(ctx, "transactionSubscribe", append([]any{filter}, options...), "transactionUnsubscribe")
}

func (c *SolanaSubscriptions) RawSubscribe(ctx context.Context, method string, params any, unsubscribeMethod string) (*Subscription, error) {
	var id json.RawMessage
	if err := c.transport.request(ctx, method, params, &id); err != nil {
		return nil, err
	}
	channel := c.transport.register(id)
	return &Subscription{ID: id, transport: c.transport, unsubscribeMethod: unsubscribeMethod, notifications: channel}, nil
}

func (c *SolanaSubscriptions) Raw(ctx context.Context, method string, params, result any) error {
	return c.transport.request(ctx, method, params, result)
}

func (c *SolanaSubscriptions) close() error { return c.transport.close() }

type EthereumSubscriptions struct{ transport *webSocketTransport }

func (c *EthereumSubscriptions) Endpoint() string { return c.transport.endpoint() }

func (c *EthereumSubscriptions) Subscribe(ctx context.Context, subscription string, options ...any) (*Subscription, error) {
	params := append([]any{subscription}, options...)
	var id json.RawMessage
	if err := c.transport.request(ctx, "eth_subscribe", params, &id); err != nil {
		return nil, err
	}
	channel := c.transport.register(id)
	return &Subscription{ID: id, transport: c.transport, unsubscribeMethod: "eth_unsubscribe", notifications: channel}, nil
}

func (c *EthereumSubscriptions) Raw(ctx context.Context, method string, params, result any) error {
	return c.transport.request(ctx, method, params, result)
}

func (c *EthereumSubscriptions) close() error { return c.transport.close() }
