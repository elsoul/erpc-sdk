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

func localQueryEscape(value string) string {
	return url.QueryEscape(value)
}

func localSourceSwapURL(base *url.URL, chain string, params [][2]string) *url.URL {
	copyURL := *base
	prefix := strings.TrimRight(copyURL.Path, "/")
	copyURL.Path = prefix + "/get-swap/" + chain
	copyURL.RawPath = ""
	parts := make([]string, len(params))
	for index, pair := range params {
		parts[index] = localQueryEscape(pair[0]) + "=" + localQueryEscape(pair[1])
	}
	copyURL.RawQuery = strings.Join(parts, "&")
	return &copyURL
}

func localHTTPResponseBody(ctx context.Context, response *http.Response, readFailure BridgeErrorCode, maxBytes int) (string, error) {
	if response == nil || response.Body == nil {
		return "", errors.New("response")
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, int64(maxBytes)+1))
	if err != nil {
		if ctx != nil && ctx.Err() != nil {
			if ctx.Err() == context.DeadlineExceeded {
				return "", bridgeError(BridgeTimeout)
			}
			return "", bridgeError(BridgeAborted)
		}
		return "", localError(readFailure)
	}
	if len(data) > maxBytes {
		return "", errors.New("body")
	}
	return string(data), nil
}

func localFetchSourceSwap(ctx context.Context, runtime *mayanSwiftV2LocalRuntime, endpoint *url.URL) (string, *bridgeJSONNode, error) {
	if runtime == nil || runtime.client == nil || runtime.client.config.get().httpClient == nil {
		return "", nil, localError(BridgeProviderTransport)
	}
	if ctx == nil {
		ctx = context.Background()
	}
	requestContext, cancel := context.WithTimeout(ctx, runtime.client.config.get().timeout)
	defer cancel()
	request, err := http.NewRequestWithContext(requestContext, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return "", nil, localError(BridgeProviderTransport)
	}
	request.Header.Set("Accept", "application/json")
	response, err := runtime.client.config.get().httpClient.Do(request)
	if err != nil {
		var bridgeErr *BridgeError
		if errors.As(err, &bridgeErr) && bridgeErr != nil {
			return "", nil, bridgeErr
		}
		if ctx.Err() != nil {
			if ctx.Err() == context.DeadlineExceeded {
				return "", nil, bridgeError(BridgeTimeout)
			}
			return "", nil, bridgeError(BridgeAborted)
		}
		if requestContext.Err() == context.DeadlineExceeded {
			return "", nil, bridgeError(BridgeTimeout)
		}
		if requestContext.Err() == context.Canceled {
			return "", nil, bridgeError(BridgeAborted)
		}
		return "", nil, localError(BridgeProviderTransport)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if response.Body != nil {
			_ = response.Body.Close()
		}
		return "", nil, bridgeHTTPError(BridgeProviderHTTP, response.StatusCode)
	}
	body, err := localHTTPResponseBody(requestContext, response, BridgeProviderTransport, localMaxLocalResponseBytes)
	if err != nil {
		if bridgeCode(err) != "" {
			return "", nil, err
		}
		return "", nil, localError(BridgeProviderInvalidResponse)
	}
	root, err := parseBridgeJSON(body)
	if err != nil || root == nil || root.objectEntries == nil {
		return "", nil, localError(BridgeProviderInvalidResponse)
	}
	return body, root, nil
}
