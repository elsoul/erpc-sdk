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

// BatchResult is what one call in a batch got: its result, or the error of that
// call alone. A result can be JSON null.
type BatchResult struct {
	Value json.RawMessage
	Err   error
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
	// batch returns one result for each call. If settled is false, the first call
	// that failed ends it with the error of that call.
	batch(ctx context.Context, calls []BatchCall, settled bool) ([]BatchResult, error)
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

// String shows the origin of the endpoint.
func (n *RPCNamespace) String() string {
	return fmt.Sprintf("RPCNamespace{Endpoint:%q}", printedOrigin(n.Endpoint()))
}

// GoString returns the text of String.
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
// The transport never silently splits a batch. If a call fails, Batch returns only
// the error of the first one that did; BatchSettled keeps every other result.
func (n *RPCNamespace) Batch(ctx context.Context, calls []BatchCall) ([]json.RawMessage, error) {
	settled, err := n.sendBatch(ctx, calls, false)
	if err != nil {
		return nil, err
	}
	results := make([]json.RawMessage, len(settled))
	for i, result := range settled {
		results[i] = result.Value
	}
	return results, nil
}

// BatchSettled sends the same request as Batch and returns what each call got, in
// caller order. It returns an error only if the batch failed as a whole: the request
// failed, or the answers do not belong to the calls.
func (n *RPCNamespace) BatchSettled(ctx context.Context, calls []BatchCall) ([]BatchResult, error) {
	return n.sendBatch(ctx, calls, true)
}

func (n *RPCNamespace) sendBatch(ctx context.Context, calls []BatchCall, settled bool) ([]BatchResult, error) {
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
	return n.transport.batch(ctx, calls, settled)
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
