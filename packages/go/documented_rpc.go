package erpc

import (
	"context"
	"encoding/json"
	"strconv"
)

// documentedTransport sends any JSON-RPC method of one EVM chain, alone or in
// one batch. The sealed clients keep using c1HTTPTransport directly.
type documentedTransport struct {
	http     *c1HTTPTransport
	maxBatch int
}

func newDocumentedNamespace(transport *c1HTTPTransport, maxBatch int) *RPCNamespace {
	return &RPCNamespace{transport: &documentedTransport{http: transport, maxBatch: maxBatch}}
}

func (t *documentedTransport) diagnosticEndpoint() string { return t.http.publicEndpoint }

func (t *documentedTransport) ensureConfigured() error { return t.http.ensureConfigured() }

func (t *documentedTransport) request(ctx context.Context, method string, params, result any) error {
	if err := t.ensureConfigured(); err != nil {
		return err
	}
	id := t.http.nextRequestID()
	var response map[string]json.RawMessage
	if err := t.post(ctx, wireRequest{JSONRPC: "2.0", ID: id, Method: method, Params: params}, &response); err != nil {
		return err
	}
	raw, err := t.result(response, id)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, result); err != nil {
		return unexpectedResultShape()
	}
	return nil
}

func (t *documentedTransport) batch(ctx context.Context, calls []BatchCall) ([]json.RawMessage, error) {
	if err := t.ensureConfigured(); err != nil {
		return nil, err
	}
	requests, err := batchRequests(calls, t.maxBatch, t.http.nextRequestID)
	if err != nil {
		return nil, err
	}
	results := make([]json.RawMessage, len(requests))
	if len(requests) == 0 {
		return results, nil
	}
	var responses []map[string]json.RawMessage
	if err := t.post(ctx, requests, &responses); err != nil {
		return nil, err
	}
	byID := make(map[string]map[string]json.RawMessage, len(responses))
	for _, response := range responses {
		id := string(response["id"])
		if _, exists := byID[id]; exists {
			return nil, sdkError(ErrorInvalidResponse, "ERPC returned a duplicate batch id")
		}
		byID[id] = response
	}
	for i, request := range requests {
		id := strconv.FormatUint(request.ID, 10)
		response, exists := byID[id]
		if !exists {
			return nil, sdkError(ErrorInvalidResponse, "ERPC omitted a batch response")
		}
		if results[i], err = t.result(response, request.ID); err != nil {
			return nil, err
		}
		delete(byID, id)
	}
	if len(byID) != 0 {
		return nil, sdkError(ErrorInvalidResponse, "ERPC returned an unexpected batch response id")
	}
	return results, nil
}

func (t *documentedTransport) post(ctx context.Context, body, destination any) error {
	payload, err := json.Marshal(body)
	if err != nil {
		return sdkError(ErrorConfig, "RPC parameters could not be serialized")
	}
	response, err := t.http.post(ctx, payload)
	if err != nil {
		return err
	}
	if json.Unmarshal(response, destination) != nil {
		return sdkError(ErrorInvalidResponse, "ERPC returned malformed JSON")
	}
	return nil
}

// result applies the sealed clients' id and error checks and returns the
// result bytes as sent, so no number loses precision.
func (t *documentedTransport) result(response map[string]json.RawMessage, id uint64) (json.RawMessage, error) {
	envelope := make(map[string]any, 3)
	for _, name := range []string{"id", "error"} {
		if raw, exists := response[name]; exists {
			value, err := decodeC1JSON(raw)
			if err != nil {
				return nil, err
			}
			envelope[name] = value
		}
	}
	if raw, exists := response["result"]; exists {
		envelope["result"] = raw
	}
	result, err := unwrapC1JSONResponse(envelope, id, t.http.redactionVariants)
	if err != nil {
		return nil, err
	}
	return result.(json.RawMessage), nil
}

func unexpectedResultShape() error {
	return sdkError(ErrorInvalidResponse, "ERPC returned an unexpected result shape")
}

// requestNullable returns nil for a JSON null.
func requestNullable[T any](ctx context.Context, namespace *RPCNamespace, method string, params []any) (*T, error) {
	var result *T
	if err := namespace.Request(ctx, method, params, &result); err != nil {
		return nil, err
	}
	return result, nil
}

// requestValue rejects a JSON null, which encoding/json would turn into a zero value.
func requestValue[T any](ctx context.Context, namespace *RPCNamespace, method string, params []any) (T, error) {
	var zero T
	result, err := requestNullable[T](ctx, namespace, method, params)
	if err != nil {
		return zero, err
	}
	if result == nil {
		return zero, unexpectedResultShape()
	}
	return *result, nil
}

func requestStrings(ctx context.Context, namespace *RPCNamespace, method string, params []any) ([]string, error) {
	items, err := requestValue[[]*string](ctx, namespace, method, params)
	if err != nil {
		return nil, err
	}
	result := make([]string, len(items))
	for i, item := range items {
		if item == nil {
			return nil, unexpectedResultShape()
		}
		result[i] = *item
	}
	return result, nil
}

func requestJSON(ctx context.Context, namespace *RPCNamespace, method string, params []any) (json.RawMessage, error) {
	return NewRequest[json.RawMessage](namespace, method, params).Send(ctx)
}

// listOrEmpty sends a nil list as [] because nodes read null as a missing argument.
func listOrEmpty[T any](values []T) []T {
	if values == nil {
		return []T{}
	}
	return values
}
