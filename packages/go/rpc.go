package erpc

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"time"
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

type httpRPCTransport struct {
	apiKey               hidden[string]
	endpoint             hidden[*url.URL]
	evmPath              string // Avalanche: the C-Chain path below endpoint
	publicEndpoint       hidden[string]
	headers              hidden[http.Header]
	timeout              time.Duration
	client               *http.Client
	direct               bool
	unavailableNamespace string
	redactionVariants    hidden[[]string]
	nextID               atomic.Uint64
	maxBatch             int
}

type wireRequest struct {
	JSONRPC string `json:"jsonrpc"`
	ID      uint64 `json:"id"`
	Method  string `json:"method"`
	Params  any    `json:"params,omitempty"`
}

type wireResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      uint64          `json:"id"`
	Result  json.RawMessage `json:"result"`
	Error   *rpcErrorObject `json:"error"`
}

type rpcErrorObject struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func newHTTPRPCTransport(config resolvedConfig, endpoint *url.URL) *httpRPCTransport {
	t := &httpRPCTransport{
		apiKey: hide(config.apiKey), endpoint: hide(cloneURL(endpoint)), publicEndpoint: hide(publicEndpointURL(endpoint)),
		headers: hide(config.headers.Clone()), timeout: config.timeout, client: config.httpClient,
		redactionVariants: hide(hostedRedactionVariants(config.apiKey, config.headers, endpoint)), maxBatch: 256,
	}
	t.nextID.Store(0)
	return t
}

func newDirectHTTPRPCTransport(config resolvedConfig, endpoint *resolvedRPCEndpointConfig) *httpRPCTransport {
	t := &httpRPCTransport{
		endpoint: hide(cloneURL(endpoint.httpURL)), publicEndpoint: hide(publicEndpointURL(endpoint.httpURL)),
		headers: hide(endpoint.headers.Clone()), timeout: config.timeout, client: noRedirectHTTPClient(config.httpClient),
		direct: true, redactionVariants: hide(append([]string(nil), endpoint.redactionVariants...)), maxBatch: 256,
	}
	t.nextID.Store(0)
	return t
}

// repeatedKey marks the value that says whether net/http repeated a request.
type repeatedKey struct{}

// newRequest limits how often net/http repeats a request with a body. It has to repeat
// one that an HTTP/2 endpoint did not handle because it closes the connection, but after
// a reset with PROTOCOL_ERROR it repeats without a limit. It can ask for the body twice
// for one repeat, so this allows three repeats or more, and never more than six.
func newRequest(ctx context.Context, method, endpoint string, body io.Reader) (*http.Request, error) {
	repeated := new(bool)
	request, err := http.NewRequestWithContext(context.WithValue(ctx, repeatedKey{}, repeated), method, endpoint, body)
	if err != nil || request.GetBody == nil {
		return request, err
	}
	again, asked := request.GetBody, 0
	request.GetBody = func() (io.ReadCloser, error) {
		*repeated = true
		if asked++; asked > 6 {
			return nil, io.ErrUnexpectedEOF
		}
		return again()
	}
	return request, nil
}

// withoutRedirects copies a client so that a redirect answer is returned as it
// is. The supplied client is not changed.
func withoutRedirects(client *http.Client) *http.Client {
	if client == nil {
		client = &http.Client{}
	}
	copy := *client
	copy.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	return &copy
}

func noRedirectHTTPClient(client *http.Client) *http.Client {
	client = withoutRedirects(client)
	// A direct endpoint is the complete caller-selected target. Do not let a
	// supplied jar add ambient cookies to that target; explicit Cookie headers
	// remain on the request itself.
	client.Jar = nil
	return client
}

// hostedRedactionVariants lists the spellings of the API key, of the caller's
// global header values, and of the path of a caller's own endpoint. The shorter
// path segments are the routes that the SDK adds, such as "bitcoin".
func hostedRedactionVariants(apiKey string, headers http.Header, endpoint *url.URL) []string {
	values := make(map[string]struct{})
	for _, variant := range append(credentialVariants(apiKey), directRedactionVariants(nil, nil, headers)...) {
		values[variant] = struct{}{}
	}
	for _, segment := range directRedactionVariants(endpoint, nil, nil) {
		if len(segment) >= unboundedVariantLength {
			values[segment] = struct{}{}
		}
	}
	return sortedVariants(values)
}

func newUnavailableHTTPRPCTransport(config resolvedConfig, namespace string) *httpRPCTransport {
	endpoint := unavailableEndpoint(namespace)
	t := &httpRPCTransport{
		endpoint: hide(endpoint), publicEndpoint: hide(endpoint.String()), timeout: config.timeout,
		client: config.httpClient, unavailableNamespace: namespace, maxBatch: 256,
	}
	t.nextID.Store(0)
	return t
}

func cloneURL(endpoint *url.URL) *url.URL {
	if endpoint == nil {
		return nil
	}
	copy := *endpoint
	return &copy
}

func (t *httpRPCTransport) id() uint64 { return t.nextID.Add(1) }

func (t *httpRPCTransport) diagnosticEndpoint() string { return t.publicEndpoint.get() }

func (t *httpRPCTransport) request(ctx context.Context, method string, params, result any) error {
	if err := t.ensureConfigured(); err != nil {
		return err
	}
	id := t.id()
	var response wireResponse
	if err := t.post(ctx, t.endpointFor(method), wireRequest{JSONRPC: "2.0", ID: id, Method: method, Params: params}, &response); err != nil {
		return err
	}
	if response.ID != id {
		return sdkError(ErrorInvalidResponse, "ERPC returned an unexpected response id")
	}
	if response.Error != nil {
		return t.rpcError(response.Error)
	}
	if response.Result == nil {
		return sdkError(ErrorInvalidResponse, "ERPC returned an invalid response")
	}
	if err := json.Unmarshal(response.Result, result); err != nil {
		return sdkError(ErrorInvalidResponse, "ERPC returned an unexpected result shape")
	}
	return nil
}

// batchRequests numbers the calls in order and refuses more than limit.
func batchRequests(calls []BatchCall, limit int, nextID func() uint64) ([]wireRequest, error) {
	if len(calls) > limit {
		return nil, sdkError(ErrorInvalidResponse, fmt.Sprintf("a batch may contain at most %d calls", limit))
	}
	requests := make([]wireRequest, len(calls))
	for i, call := range calls {
		requests[i] = wireRequest{JSONRPC: "2.0", ID: nextID(), Method: call.Method, Params: call.Params}
	}
	return requests, nil
}

func (t *httpRPCTransport) batch(ctx context.Context, calls []BatchCall) ([]json.RawMessage, error) {
	if err := t.ensureConfigured(); err != nil {
		return nil, err
	}
	requests, err := batchRequests(calls, t.maxBatch, t.id)
	if err != nil {
		return nil, err
	}
	if len(requests) == 0 {
		return []json.RawMessage{}, nil
	}
	var body json.RawMessage
	if err := t.post(ctx, t.endpointFor(""), requests, &body); err != nil {
		return nil, err
	}
	var responses []wireResponse
	if json.Unmarshal(body, &responses) != nil {
		// A node may answer a whole batch with one error object.
		var response struct{ Error *rpcErrorObject }
		if json.Unmarshal(body, &response) != nil || response.Error == nil {
			return nil, malformedJSON()
		}
		return nil, t.rpcError(response.Error)
	}
	byID := make(map[uint64]wireResponse, len(responses))
	for _, response := range responses {
		if _, exists := byID[response.ID]; exists {
			return nil, sdkError(ErrorInvalidResponse, "ERPC returned a duplicate batch id")
		}
		byID[response.ID] = response
	}
	results := make([]json.RawMessage, len(requests))
	for i, request := range requests {
		id := request.ID
		response, exists := byID[id]
		if !exists {
			return nil, sdkError(ErrorInvalidResponse, "ERPC omitted a batch response")
		}
		if response.Error != nil {
			return nil, t.rpcError(response.Error)
		}
		if response.Result == nil {
			return nil, sdkError(ErrorInvalidResponse, "ERPC returned an invalid batch item")
		}
		results[i] = response.Result
		delete(byID, id)
	}
	if len(byID) != 0 {
		return nil, sdkError(ErrorInvalidResponse, "ERPC returned an unexpected batch response id")
	}
	return results, nil
}

// endpointFor sends a native Avalanche method, which has a dot in its name, to
// the endpoint itself and every other call to evmPath below it.
func (t *httpRPCTransport) endpointFor(method string) *url.URL {
	if t.evmPath == "" || strings.Contains(method, ".") {
		return t.endpoint.get()
	}
	return endpointPath(t.endpoint.get(), t.evmPath)
}

func (t *httpRPCTransport) post(ctx context.Context, endpoint *url.URL, body, destination any) error {
	if err := t.ensureConfigured(); err != nil {
		return err
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return sdkError(ErrorConfig, "RPC parameters could not be serialized")
	}
	u := *endpoint
	if !t.direct {
		query := u.Query()
		query.Set("api-key", t.apiKey.get())
		u.RawQuery = query.Encode()
	}
	requestContext, cancel := context.WithTimeout(ctx, t.timeout)
	defer cancel()
	request, err := newRequest(requestContext, http.MethodPost, u.String(), bytes.NewReader(payload))
	if err != nil {
		return sdkError(ErrorConfig, "unable to create RPC request")
	}
	request.Header = t.headers.get().Clone()
	request.Header.Set("Content-Type", "application/json")
	if t.direct {
		request.Header.Set("Accept", "application/json")
	}
	response, err := t.client.Do(request)
	if err != nil {
		if requestContext.Err() != nil {
			return requestContext.Err()
		}
		return unsentRequestError(request, err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return httpError(requestContext, response, t.redactionVariants.get())
	}
	return decodeResponse(requestContext, response.Body, destination)
}

// decodeResponse tells an answer that did not arrive in full from one that is
// not JSON.
func decodeResponse(ctx context.Context, body io.Reader, destination any) error {
	reader := &errorReader{reader: io.LimitReader(body, 16<<20)}
	switch err := json.NewDecoder(reader).Decode(destination); {
	case err == nil:
		return nil
	case reader.err == nil:
		return malformedJSON()
	case ctx.Err() != nil:
		return ctx.Err()
	default:
		return transportError(reader.err, "unable to read ERPC response")
	}
}

// errorReader keeps the error of a read, which encoding/json does not always return.
type errorReader struct {
	reader io.Reader
	err    error
}

func (r *errorReader) Read(buffer []byte) (int, error) {
	count, err := r.reader.Read(buffer)
	if err != nil && err != io.EOF {
		r.err = err
	}
	return count, err
}

// unsentRequestError tells a header that net/http refuses from a failed connection.
func unsentRequestError(request *http.Request, err error) error {
	for name, values := range request.Header {
		for _, value := range values {
			if !c1ValidHeaderToken(name) || strings.ContainsFunc(value, func(r rune) bool { return r < ' ' && r != '\t' || r == 0x7f }) {
				return sdkError(ErrorConfig, "HTTP headers are invalid")
			}
		}
	}
	return sendError(request, err)
}

func (t *httpRPCTransport) rpcError(value *rpcErrorObject) error {
	return &Error{
		Kind: ErrorRPC, Code: value.Code,
		Message: redactString(value.Message, t.redactionVariants.get()),
		Data:    redactJSONWithVariants(value.Data, t.redactionVariants.get()),
	}
}

func (t *httpRPCTransport) ensureConfigured() error {
	if t.unavailableNamespace != "" {
		return notConfiguredError(t.unavailableNamespace)
	}
	return nil
}

func (t *httpRPCTransport) String() string {
	return fmt.Sprintf("HTTPRPCTransport{Endpoint:%q}", printedOrigin(t.publicEndpoint.get()))
}

func (t *httpRPCTransport) GoString() string { return t.String() }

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
