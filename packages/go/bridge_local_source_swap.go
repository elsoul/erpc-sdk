package erpc

// The source-swap request, and reading its bounded response.

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
)

func localEndpointURL(value string) (*url.URL, error) {
	if value == "" {
		value = localSourceSwapEndpoint
	}
	if strings.TrimSpace(value) != value || value == "" || strings.ContainsAny(value, "?#") || !strings.Contains(value, "://") {
		return nil, errors.New("endpoint")
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil, errors.New("endpoint")
	}
	host := strings.ToLower(parsed.Hostname())
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "https" && !(scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "::1")) {
		return nil, errors.New("endpoint")
	}
	parsed.Scheme = scheme
	parsed.Path = strings.TrimRight(parsed.Path, "/")
	if parsed.Path == "" {
		parsed.Path = "/"
	}
	parsed.RawPath = ""
	return parsed, nil
}

func localSourceSwapURL(base *url.URL, chain string, params [][2]string) *url.URL {
	endpoint := endpointPath(base, "get-swap/"+chain)
	for _, pair := range params {
		endpoint.RawQuery = addQueryKey(endpoint.RawQuery, pair[0], pair[1])
	}
	return endpoint
}

// localSend sends one request of a local build. A call that gets no answer
// returns code, unless its context has ended.
func localSend(ctx context.Context, client *http.Client, request *http.Request, code BridgeErrorCode) (*http.Response, error) {
	response, err := client.Do(request)
	if err == nil {
		return response, nil
	}
	var bridgeErr *BridgeError
	if errors.As(err, &bridgeErr) && bridgeErr != nil {
		return nil, bridgeErr
	}
	for _, called := range []context.Context{ctx, request.Context()} {
		if stopped := bridgeStopReason(called); stopped != nil {
			return nil, stopped
		}
	}
	return nil, bridgeError(code)
}

func localHTTPResponseBody(ctx context.Context, response *http.Response, readFailure BridgeErrorCode, maxBytes int) (string, error) {
	if response == nil || response.Body == nil {
		return "", errors.New("response")
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, int64(maxBytes)+1))
	if err != nil {
		if stopped := bridgeStopReason(ctx); stopped != nil {
			return "", stopped
		}
		return "", bridgeError(readFailure)
	}
	if len(data) > maxBytes {
		return "", errors.New("body")
	}
	return string(data), nil
}

// localReadObject reads the JSON object of an answer. It returns readFailure
// for an answer that did not arrive, and invalid for one that is something
// else.
func localReadObject(ctx context.Context, response *http.Response, readFailure, invalid BridgeErrorCode) (string, *bridgeJSONNode, error) {
	body, err := localHTTPResponseBody(ctx, response, readFailure, localMaxLocalResponseBytes)
	if bridgeCode(err) != "" {
		return "", nil, err
	}
	if err != nil {
		return "", nil, bridgeError(invalid)
	}
	root, err := parseBridgeJSON(body)
	if err != nil || root.objectEntries == nil {
		return "", nil, bridgeError(invalid)
	}
	return body, root, nil
}

func localFetchSourceSwap(ctx context.Context, runtime *mayanSwiftV2LocalRuntime, endpoint *url.URL) (string, *bridgeJSONNode, error) {
	if runtime == nil || runtime.client == nil || runtime.client.config.get().httpClient == nil {
		return "", nil, bridgeError(BridgeProviderTransport)
	}
	if ctx == nil {
		ctx = context.Background()
	}
	requestContext, cancel := context.WithTimeout(ctx, runtime.client.config.get().timeout)
	defer cancel()
	request, err := newRequest(requestContext, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return "", nil, bridgeError(BridgeProviderTransport)
	}
	request.Header.Set("Accept", "application/json")
	response, err := localSend(ctx, runtime.client.config.get().httpClient, request, BridgeProviderTransport)
	if err != nil {
		return "", nil, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if response.Body != nil {
			_ = response.Body.Close()
		}
		return "", nil, bridgeHTTPError(BridgeProviderHTTP, response.StatusCode)
	}
	return localReadObject(requestContext, response, BridgeProviderTransport, BridgeProviderInvalidResponse)
}
