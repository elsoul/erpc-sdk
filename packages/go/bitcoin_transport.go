package erpc

// The HTTP transport of Bitcoin, NEAR, TRON, and the EVM chains other than
// Ethereum and Avalanche.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

// c1HTTPTransport sends one POST per call: no retry, no redirect. It is private
// and has no Raw or Batch of its own; documentedTransport adds those.
type c1HTTPTransport struct {
	requestEndpoint      hidden[*url.URL]
	publicEndpoint       string
	headers              hidden[http.Header]
	timeout              time.Duration
	client               *http.Client
	direct               bool
	bitcoin              bool
	maxBodyBytes         int64
	unavailableNamespace string
	redactionVariants    hidden[[]string]
	facts                c1MethodFacts
	nextID               atomic.Uint64
}

type c1WireRequest struct {
	JSONRPC string `json:"jsonrpc"`
	ID      uint64 `json:"id"`
	Method  string `json:"method"`
	Params  []any  `json:"params"`
}

type c1NamedWireRequest struct {
	JSONRPC string         `json:"jsonrpc"`
	ID      uint64         `json:"id"`
	Method  string         `json:"method"`
	Params  map[string]any `json:"params"`
}

func newC1BitcoinTransport(
	config resolvedConfig,
	hostedEndpoint *url.URL,
	directEndpoint *resolvedRPCEndpointConfig,
	facts c1MethodFacts,
) *c1HTTPTransport {
	return newC1Transport(config, hostedEndpoint, directEndpoint, facts, true, "bitcoin.rpc")
}

func newC1EVMTransport(
	config resolvedConfig,
	hostedEndpoint *url.URL,
	directEndpoint *resolvedRPCEndpointConfig,
	facts c1MethodFacts,
	namespace string,
) *c1HTTPTransport {
	return newC1Transport(config, hostedEndpoint, directEndpoint, facts, false, namespace)
}

func newC1Transport(
	config resolvedConfig,
	hostedEndpoint *url.URL,
	directEndpoint *resolvedRPCEndpointConfig,
	facts c1MethodFacts,
	bitcoin bool,
	namespace string,
) *c1HTTPTransport {
	transport := &c1HTTPTransport{
		timeout: config.timeout,
		facts:   facts,
		bitcoin: bitcoin,
		nextID:  atomic.Uint64{},
	}
	transport.nextID.Store(0)
	if bitcoin {
		transport.maxBodyBytes = bitcoinMaxBodyBytes
	} else {
		// EVM responses retain the legacy 16 MiB safety bound while their
		// numeric semantics stay ordinary wire strings.
		transport.maxBodyBytes = 16 << 20
	}

	if directEndpoint != nil {
		transport.direct = true
		transport.requestEndpoint = hide(cloneURL(directEndpoint.httpURL))
		transport.headers = hide(directEndpoint.headers.Clone())
		transport.publicEndpoint = c1OriginRoot(directEndpoint.httpURL)
		transport.redactionVariants = hide(directRedactionVariants(
			directEndpoint.httpURL,
			directEndpoint.webSocketURL,
			directEndpoint.headers,
		))
		transport.client = c1NoRedirectHTTPClient(config.httpClient)
		return transport
	}

	if strings.TrimSpace(config.apiKey) == "" || hostedEndpoint == nil {
		transport.unavailableNamespace = namespace
		transport.publicEndpoint = ""
		transport.client = config.httpClient
		return transport
	}
	apiKey := strings.TrimSpace(config.apiKey)
	endpoint := cloneURL(hostedEndpoint)
	endpoint.RawQuery = removeQueryKeyFold(endpoint.RawQuery, "api-key")
	if !bitcoin {
		endpoint.RawQuery = addQueryKey(endpoint.RawQuery, "api-key", apiKey)
	}
	headers := config.headers.Clone()
	if bitcoin {
		deleteHeaderFold(headers, "Authorization")
		headers.Set("Authorization", "Bearer "+apiKey)
	}
	transport.requestEndpoint = hide(endpoint)
	transport.publicEndpoint = c1OriginRoot(endpoint)
	transport.headers = hide(headers)
	transport.redactionVariants = hide(hostedRedactionVariants(apiKey, config.headers, hostedEndpoint))
	transport.client = c1NoRedirectHTTPClient(config.httpClient)
	return transport
}

func (transport *c1HTTPTransport) ensureConfigured() error {
	if transport.unavailableNamespace != "" {
		return notConfiguredError(transport.unavailableNamespace)
	}
	if transport.requestEndpoint.get() == nil || transport.client == nil {
		return sdkError(ErrorConfig, "RPC endpoint is unavailable")
	}
	if !c1HeadersValid(transport.headers.get()) {
		return sdkError(ErrorConfig, "HTTP headers are invalid")
	}
	return nil
}

func (transport *c1HTTPTransport) nextRequestID() uint64 {
	return transport.nextID.Add(1)
}

func (transport *c1HTTPTransport) requestBitcoin(ctx context.Context, method string, params []any) (any, error) {
	if err := transport.ensureConfigured(); err != nil {
		return nil, err
	}
	if !transport.facts.containsWire(method) {
		return nil, sdkError(ErrorConfig, "Bitcoin method is not in the accepted named-read contract")
	}
	requestID := transport.nextRequestID()
	payload, err := json.Marshal(c1WireRequest{JSONRPC: "2.0", ID: requestID, Method: method, Params: normalizeParams(params)})
	if err != nil {
		return nil, sdkError(ErrorConfig, "RPC parameters could not be serialized")
	}
	body, err := transport.post(ctx, payload)
	if err != nil {
		return nil, err
	}
	decoded, err := decodeBitcoinJSON(body)
	if err != nil {
		return nil, err
	}
	return unwrapC1JSONResponse(decoded, requestID, transport.redactionVariants.get())
}

func (transport *c1HTTPTransport) requestJSON(ctx context.Context, method string, params []any) (any, error) {
	if err := transport.ensureConfigured(); err != nil {
		return nil, err
	}
	if !transport.facts.containsWire(method) {
		return nil, sdkError(ErrorConfig, "JSON-RPC method is not in the accepted named-read contract")
	}
	requestID := transport.nextRequestID()
	payload, err := json.Marshal(c1WireRequest{JSONRPC: "2.0", ID: requestID, Method: method, Params: normalizeParams(params)})
	if err != nil {
		return nil, sdkError(ErrorConfig, "RPC parameters could not be serialized")
	}
	body, err := transport.post(ctx, payload)
	if err != nil {
		return nil, err
	}
	decoded, err := decodeC1JSON(body)
	if err != nil {
		return nil, err
	}
	return unwrapC1JSONResponse(decoded, requestID, transport.redactionVariants.get())
}

func (transport *c1HTTPTransport) requestNamedJSON(ctx context.Context, method string, params map[string]any) (any, error) {
	if err := transport.ensureConfigured(); err != nil {
		return nil, err
	}
	if !transport.facts.containsWire(method) {
		return nil, sdkError(ErrorConfig, "JSON-RPC method is not in the accepted named-read contract")
	}
	requestID := transport.nextRequestID()
	payload, err := json.Marshal(c1NamedWireRequest{JSONRPC: "2.0", ID: requestID, Method: method, Params: params})
	if err != nil {
		return nil, sdkError(ErrorConfig, "RPC parameters could not be serialized")
	}
	body, err := transport.post(ctx, payload)
	if err != nil {
		return nil, err
	}
	decoded, err := decodeC1JSON(body)
	if err != nil {
		return nil, err
	}
	return unwrapC1JSONResponse(decoded, requestID, transport.redactionVariants.get())
}

func normalizeParams(params []any) []any {
	if params == nil {
		return []any{}
	}
	return params
}

func (transport *c1HTTPTransport) post(ctx context.Context, payload []byte) ([]byte, error) {
	return transport.postTo(ctx, transport.requestEndpoint.get(), payload)
}

func (transport *c1HTTPTransport) postTo(ctx context.Context, endpoint *url.URL, payload []byte) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	requestContext, cancel := context.WithTimeout(ctx, transport.timeout)
	defer cancel()
	request, err := newRequest(requestContext, http.MethodPost, endpoint.String(), bytes.NewReader(payload))
	if err != nil {
		return nil, sdkError(ErrorConfig, "unable to create RPC request")
	}
	request.Header = transport.headers.get().Clone()
	if request.Header == nil {
		request.Header = make(http.Header)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	response, err := transport.client.Do(request)
	if err != nil {
		if requestContext.Err() != nil {
			return nil, requestContext.Err()
		}
		return nil, sendError(request, err)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if response.Body != nil {
			defer response.Body.Close()
		}
		return nil, httpError(requestContext, response, transport.redactionVariants.get())
	}
	if response.Body == nil {
		return nil, bitcoinInvalidResponse()
	}
	defer response.Body.Close()
	body, err := c1ReadResponseBody(requestContext, response.Body, transport.maxBodyBytes)
	if err != nil {
		if requestContext.Err() != nil {
			return nil, requestContext.Err()
		}
		if err == errC1BodyLimit || err == errC1InvalidUTF8 {
			return nil, bitcoinInvalidResponse()
		}
		return nil, transportError(err, "unable to read ERPC response")
	}
	return body, nil
}

var (
	errC1BodyLimit   = errors.New("c1 response body limit")
	errC1InvalidUTF8 = errors.New("c1 response body is not valid UTF-8")
)

type c1ReadResult struct {
	count int
	err   error
}

func c1ReadResponseBody(ctx context.Context, body io.ReadCloser, maximum int64) ([]byte, error) {
	const chunkSize = 32 * 1024
	buffer := bytes.NewBuffer(nil)
	chunk := make([]byte, chunkSize)
	var total int64
	for {
		resultChannel := make(chan c1ReadResult, 1)
		go func() {
			count, err := body.Read(chunk)
			resultChannel <- c1ReadResult{count: count, err: err}
		}()
		select {
		case <-ctx.Done():
			_ = body.Close()
			return nil, ctx.Err()
		case result := <-resultChannel:
			if result.count > 0 {
				if result.count > len(chunk) || total > maximum-int64(result.count) {
					_ = body.Close()
					return nil, errC1BodyLimit
				}
				total += int64(result.count)
				_, _ = buffer.Write(chunk[:result.count])
			}
			if result.err != nil {
				if result.err == io.EOF {
					if !utf8.Valid(buffer.Bytes()) {
						return nil, errC1InvalidUTF8
					}
					return buffer.Bytes(), nil
				}
				return nil, result.err
			}
		}
	}
}

func decodeC1JSON(value []byte) (any, error) {
	if !utf8.Valid(value) {
		return nil, bitcoinInvalidResponse()
	}
	decoder := json.NewDecoder(bytes.NewReader(value))
	decoder.UseNumber()
	var result any
	if err := decoder.Decode(&result); err != nil {
		return nil, bitcoinInvalidResponse()
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return nil, bitcoinInvalidResponse()
	}
	return result, nil
}

func unwrapC1JSONResponse(value any, expectedID uint64, variants []string) (any, error) {
	response, ok := bitcoinObject(value)
	if !ok || !bitcoinRPCIDMatches(response["id"], expectedID) {
		return nil, bitcoinInvalidResponse()
	}
	if errorValue, exists := response["error"]; exists && errorValue != nil {
		return nil, c1RPCError(errorValue, variants)
	}
	result, ok := response["result"]
	if !ok {
		return nil, bitcoinInvalidResponse()
	}
	return result, nil
}

// c1RPCError turns a JSON-RPC error object into a redacted Error.
func c1RPCError(value any, variants []string) error {
	errorObject, ok := bitcoinObject(value)
	if !ok {
		return bitcoinInvalidResponse()
	}
	code, ok := bitcoinRPCCode(errorObject["code"])
	message, messageOK := errorObject["message"].(string)
	if !ok || !messageOK {
		return bitcoinInvalidResponse()
	}
	err := &Error{Kind: ErrorRPC, Code: code, Message: redactString(message, variants)}
	if data, present := errorObject["data"]; present {
		err.Data = bitcoinRedactJSON(data, variants)
	}
	return err
}
