package erpc

// The HTTP transport for JSON-RPC calls and batches.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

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
	return &httpRPCTransport{
		apiKey: hide(config.apiKey), endpoint: hide(cloneURL(endpoint)), publicEndpoint: hide(publicEndpointURL(endpoint)),
		headers: hide(config.headers.Clone()), timeout: config.timeout, client: config.httpClient,
		redactionVariants: hostedRedactions(config.apiKey, config.headers, endpoint), maxBatch: 256,
	}
}

func newDirectHTTPRPCTransport(config resolvedConfig, endpoint *resolvedRPCEndpointConfig) *httpRPCTransport {
	return &httpRPCTransport{
		endpoint: hide(cloneURL(endpoint.httpURL)), publicEndpoint: hide(publicEndpointURL(endpoint.httpURL)),
		headers: hide(endpoint.headers.Clone()), timeout: config.timeout, client: noRedirectHTTPClient(config.httpClient),
		direct: true, redactionVariants: endpoint.redactionVariants, maxBatch: 256,
	}
}

// hostedRedactions holds the list of hostedRedactionVariants for a transport, and
// builds it when an error first needs it.
func hostedRedactions(apiKey string, headers http.Header, endpoint *url.URL) hidden[[]string] {
	return sync.OnceValue(func() []string { return hostedRedactionVariants(apiKey, headers, endpoint) })
}

// hostedRedactionVariants lists the spellings of the API key, of the caller's
// global header values, and of the user name, the password, and the path of a
// caller's own endpoint. The shorter path segments are the routes that the SDK
// adds, such as "bitcoin".
func hostedRedactionVariants(apiKey string, headers http.Header, endpoint *url.URL) []string {
	values := make(map[string]struct{})
	for _, variants := range [][]string{credentialVariants(apiKey), directRedactionVariants(nil, nil, headers), loginVariants(endpoint)} {
		for _, variant := range variants {
			values[variant] = struct{}{}
		}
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
	return &httpRPCTransport{
		endpoint: hide(endpoint), publicEndpoint: hide(endpoint.String()), timeout: config.timeout,
		client: config.httpClient, unavailableNamespace: namespace, maxBatch: 256,
	}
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

// batchResults takes the answer to each call out of answers, in caller order. The
// first call that failed ends the batch, unless settled keeps its error in place.
func batchResults[K comparable, A any](
	requests []wireRequest,
	answers map[K]A,
	key func(id uint64) K,
	read func(answer A, id uint64) (json.RawMessage, error),
	settled bool,
) ([]BatchResult, error) {
	results := make([]BatchResult, len(requests))
	for i, request := range requests {
		id := key(request.ID)
		if answer, exists := answers[id]; exists {
			results[i].Value, results[i].Err = read(answer, request.ID)
		} else {
			results[i].Err = sdkError(ErrorInvalidResponse, "ERPC omitted a batch response")
		}
		if err := results[i].Err; err != nil && !settled {
			return nil, err
		}
		delete(answers, id)
	}
	if len(answers) != 0 {
		return nil, sdkError(ErrorInvalidResponse, "ERPC returned an unexpected batch response id")
	}
	return results, nil
}

func (t *httpRPCTransport) batch(ctx context.Context, calls []BatchCall, settled bool) ([]BatchResult, error) {
	if err := t.ensureConfigured(); err != nil {
		return nil, err
	}
	requests, err := batchRequests(calls, t.maxBatch, t.id)
	if err != nil {
		return nil, err
	}
	if len(requests) == 0 {
		return []BatchResult{}, nil
	}
	var body json.RawMessage
	if err := t.post(ctx, t.endpointFor(""), requests, &body); err != nil {
		return nil, err
	}
	responses, err := t.batchResponses(body, settled)
	if err != nil {
		return nil, err
	}
	byID := make(map[uint64]wireResponse, len(responses))
	for _, response := range responses {
		if _, exists := byID[response.ID]; exists {
			return nil, sdkError(ErrorInvalidResponse, "ERPC returned a duplicate batch id")
		}
		byID[response.ID] = response
	}
	return batchResults(requests, byID, func(id uint64) uint64 { return id }, t.batchResult, settled)
}

// batchResponses reads the list of answers. An answer with a field of the wrong type
// fails the batch, unless settled reduces it to its id, which fails its call alone.
func (t *httpRPCTransport) batchResponses(body json.RawMessage, settled bool) ([]wireResponse, error) {
	var responses []wireResponse
	if json.Unmarshal(body, &responses) == nil && (responses != nil || !settled) {
		return responses, nil
	}
	var items []json.RawMessage
	if settled && json.Unmarshal(body, &items) == nil && items != nil {
		responses = make([]wireResponse, len(items))
		for i, item := range items {
			if json.Unmarshal(item, &responses[i]) != nil {
				responses[i] = wireResponse{ID: responses[i].ID}
			}
		}
		return responses, nil
	}
	// A node may answer a whole batch with one error object.
	var response struct{ Error *rpcErrorObject }
	if json.Unmarshal(body, &response) != nil || response.Error == nil {
		return nil, malformedJSON()
	}
	return nil, t.rpcError(response.Error)
}

func (t *httpRPCTransport) batchResult(response wireResponse, _ uint64) (json.RawMessage, error) {
	if response.Error != nil {
		return nil, t.rpcError(response.Error)
	}
	if response.Result == nil {
		return nil, sdkError(ErrorInvalidResponse, "ERPC returned an invalid batch item")
	}
	return response.Result, nil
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
	setHeader(request.Header, "Content-Type", "application/json")
	if t.direct {
		setHeader(request.Header, "Accept", "application/json")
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
		return httpError(requestContext, response, t.redactionVariants.get(), !t.direct)
	}
	return decodeResponse(requestContext, response.Body, destination)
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
