package erpc

import (
	"bytes"
	"context"
	"encoding/json"
	"strconv"
)

// documentedTransport sends any JSON-RPC method of one chain, alone or in one
// batch.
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
	body, err := t.post(ctx, wireRequest{JSONRPC: "2.0", ID: id, Method: method, Params: params})
	if err != nil {
		return err
	}
	var response map[string]json.RawMessage
	if json.Unmarshal(body, &response) != nil {
		return malformedJSON()
	}
	raw, err := t.result(response, id)
	if err != nil {
		return err
	}
	// UseNumber keeps every digit when the caller decodes into an any.
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if decoder.Decode(result) != nil {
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
	body, err := t.post(ctx, requests)
	if err != nil {
		return nil, err
	}
	var responses []map[string]json.RawMessage
	if json.Unmarshal(body, &responses) != nil {
		return nil, t.batchError(body)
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

func (t *documentedTransport) post(ctx context.Context, request any) ([]byte, error) {
	payload, err := json.Marshal(request)
	if err != nil {
		return nil, sdkError(ErrorConfig, "RPC parameters could not be serialized")
	}
	body, err := t.http.post(ctx, payload)
	if err != nil {
		return nil, err
	}
	if t.http.bitcoin {
		if err := preflightBitcoinJSON(body); err != nil {
			return nil, err
		}
	}
	return body, nil
}

// batchError reads the one error object a node may answer a whole batch with.
func (t *documentedTransport) batchError(body []byte) error {
	value, err := decodeC1JSON(body)
	if err != nil {
		return malformedJSON()
	}
	response, _ := bitcoinObject(value)
	if response["error"] == nil {
		return bitcoinInvalidResponse()
	}
	return c1RPCError(response["error"], t.http.redactionVariants.get())
}

// result applies the id and error checks and returns the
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
	result, err := unwrapC1JSONResponse(envelope, id, t.http.redactionVariants.get())
	if err != nil {
		return nil, err
	}
	return result.(json.RawMessage), nil
}

func malformedJSON() error {
	return sdkError(ErrorInvalidResponse, "ERPC returned malformed JSON")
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

// requestExact decodes the result with every number as a json.Number.
func requestExact(ctx context.Context, namespace *RPCNamespace, method string, params any) (any, error) {
	return NewRequest[any](namespace, method, params).Send(ctx)
}

func requestInteger(ctx context.Context, namespace *RPCNamespace, method string, params []any) (uint64, error) {
	value, err := requestExact(ctx, namespace, method, params)
	if err != nil {
		return 0, err
	}
	return asBitcoinBlockCount(value)
}

// listOrEmpty sends a nil list as [] because nodes read null as a missing argument.
func listOrEmpty[T any](values []T) []T {
	if values == nil {
		return []T{}
	}
	return values
}
