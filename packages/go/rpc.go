package erpc

// JSON-RPC as a caller uses it: single calls, batches, and pending requests.

import (
	"context"
	"encoding/json"
	"fmt"
)

// BatchCall is one call in a caller-defined, unsplit JSON-RPC batch.
type BatchCall struct {
	Method string
	Params any
}

type batchPolicy uint8

const (
	batchAny batchPolicy = iota
	batchSolanaStandard
	batchUnsupported
)

type rpcTransport interface {
	diagnosticEndpoint() string
	ensureConfigured() error
	request(ctx context.Context, method string, params, result any) error
	batch(ctx context.Context, calls []BatchCall) ([]json.RawMessage, error)
}

// RPCNamespace provides generic and batch JSON-RPC access.
type RPCNamespace struct {
	transport rpcTransport
	policy    batchPolicy
}

// Endpoint returns the public endpoint without credentials, query, or fragment.
func (n *RPCNamespace) Endpoint() string {
	if n.ensureCreated() != nil {
		return ""
	}
	return n.transport.diagnosticEndpoint()
}

// ensureCreated turns the use of a zero value into an error instead of a panic.
func (n *RPCNamespace) ensureCreated() error {
	if n == nil || n.transport == nil {
		return sdkError(ErrorConfig, "RPC client is not initialized; create it with NewClient")
	}
	return nil
}

func (n *RPCNamespace) String() string {
	return fmt.Sprintf("RPCNamespace{Endpoint:%q}", printedOrigin(n.Endpoint()))
}

func (n *RPCNamespace) GoString() string { return n.String() }

// Request executes one JSON-RPC call and decodes its result into result.
func (n *RPCNamespace) Request(ctx context.Context, method string, params any, result any) error {
	if err := n.ensureCreated(); err != nil {
		return err
	}
	return n.transport.request(ctx, method, params, result)
}

// Raw is an alias for Request for forward-compatible methods.
func (n *RPCNamespace) Raw(ctx context.Context, method string, params any, result any) error {
	return n.Request(ctx, method, params, result)
}

// Batch sends exactly one JSON-RPC batch and returns results in caller order.
// The transport never silently splits a batch.
func (n *RPCNamespace) Batch(ctx context.Context, calls []BatchCall) ([]json.RawMessage, error) {
	if err := n.ensureCreated(); err != nil {
		return nil, err
	}
	if n.policy == batchUnsupported && len(calls) != 0 {
		return nil, sdkError(ErrorBatchPolicy, "this RPC namespace does not support batching")
	}
	if n.policy == batchSolanaStandard {
		if err := validateSolanaBatch(calls); err != nil {
			return nil, err
		}
	}
	return n.transport.batch(ctx, calls)
}

// PendingRequest is an inert typed request. I/O starts when Send is called.
type PendingRequest[T any] struct {
	namespace *RPCNamespace
	method    string
	params    any
}

// NewRequest creates a typed pending JSON-RPC request.
func NewRequest[T any](namespace *RPCNamespace, method string, params any) *PendingRequest[T] {
	return &PendingRequest[T]{namespace: namespace, method: method, params: params}
}

// Send performs the pending request.
func (r *PendingRequest[T]) Send(ctx context.Context) (T, error) {
	var result T
	err := r.namespace.Request(ctx, r.method, r.params, &result)
	return result, err
}

func validateSolanaBatch(calls []BatchCall) error {
	heavy := map[string]bool{
		"getPriorityFeeEstimate": true, "getProgramAccounts": true,
		"getProgramAccountsV2": true, "getTokenLargestAccounts": true,
	}
	var hasHeavy, hasStandard bool
	for _, call := range calls {
		if heavy[call.Method] {
			hasHeavy = true
		} else {
			hasStandard = true
		}
	}
	if hasHeavy && hasStandard {
		return sdkError(ErrorBatchPolicy, "Solana indexed and standard RPC methods cannot share a batch")
	}
	return nil
}

func decodeRaw[T any](raw json.RawMessage) (T, error) {
	var result T
	if err := json.Unmarshal(raw, &result); err != nil {
		return result, sdkError(ErrorInvalidResponse, "ERPC returned an unexpected result shape")
	}
	return result, nil
}
