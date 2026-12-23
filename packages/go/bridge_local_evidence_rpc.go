package erpc

// The bounded source RPC call that evidence is read with.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

type localRPCConfig struct {
	Endpoint *url.URL
	Headers  http.Header
}

func localRPCConfigFor(runtime *mayanSwiftV2LocalRuntime, facts bridgeDirection) (localRPCConfig, error) {
	if runtime == nil || runtime.client == nil || runtime.client.config.get().localBuild == nil {
		return localRPCConfig{}, localError(BridgeLocalRPCRequired)
	}
	var endpoint *RPCEndpointConfig
	if facts.sourceChainID == bridgeEthereumChainID {
		endpoint = runtime.client.config.get().localBuild.EthereumRPC
	} else {
		endpoint = runtime.client.config.get().localBuild.SolanaRPC
	}
	if endpoint == nil || endpoint.HTTPURL == "" {
		return localRPCConfig{}, localError(BridgeLocalRPCRequired)
	}
	parsed, err := url.Parse(endpoint.HTTPURL)
	if err != nil || parsed.Host == "" || parsed.User != nil || (strings.ToLower(parsed.Scheme) != "http" && strings.ToLower(parsed.Scheme) != "https") {
		return localRPCConfig{}, localError(BridgeSourceRPCInvalidResponse)
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	if parsed.Path == "" {
		parsed.Path = "/"
	}
	parsed.RawPath = ""
	headers := endpoint.Headers.Clone()
	if headers == nil {
		headers = make(http.Header)
	}
	return localRPCConfig{Endpoint: parsed, Headers: headers}, nil
}

func localRPCRequestBody(method, params string) string {
	return `{"jsonrpc":"2.0","id":1,"method":` + strconv.Quote(method) + `,"params":` + params + `}`
}

func localRPCRequest(ctx context.Context, runtime *mayanSwiftV2LocalRuntime, config localRPCConfig, method, params string) (*bridgeJSONNode, error) {
	if runtime == nil || runtime.client == nil || runtime.client.config.get().httpClient == nil {
		return nil, localError(BridgeSourceRPCTransport)
	}
	if ctx == nil {
		ctx = context.Background()
	}
	requestContext, cancel := context.WithTimeout(ctx, runtime.client.config.get().timeout)
	defer cancel()
	body := localRPCRequestBody(method, params)
	request, err := newRequest(requestContext, http.MethodPost, config.Endpoint.String(), strings.NewReader(body))
	if err != nil {
		return nil, localError(BridgeSourceRPCInvalidResponse)
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Content-Type", "application/json")
	for name, values := range config.Headers {
		for _, value := range values {
			request.Header.Add(name, value)
		}
	}
	response, err := runtime.client.config.get().httpClient.Do(request)
	if err != nil {
		var bridgeErr *BridgeError
		if errors.As(err, &bridgeErr) && bridgeErr != nil {
			return nil, bridgeErr
		}
		if ctx.Err() != nil {
			if ctx.Err() == context.DeadlineExceeded {
				return nil, bridgeError(BridgeTimeout)
			}
			return nil, bridgeError(BridgeAborted)
		}
		if requestContext.Err() == context.DeadlineExceeded {
			return nil, bridgeError(BridgeTimeout)
		}
		if requestContext.Err() == context.Canceled {
			return nil, bridgeError(BridgeAborted)
		}
		return nil, localError(BridgeSourceRPCTransport)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if response.Body != nil {
			_ = response.Body.Close()
		}
		return nil, localError(BridgeSourceRPCTransport)
	}
	responseBody, err := localHTTPResponseBody(requestContext, response, BridgeSourceRPCTransport, localMaxLocalResponseBytes)
	if err != nil {
		if bridgeCode(err) != "" {
			return nil, err
		}
		return nil, localError(BridgeSourceRPCInvalidResponse)
	}
	root, err := parseBridgeJSON(responseBody)
	if err != nil || root == nil || root.objectEntries == nil {
		return nil, localError(BridgeSourceRPCInvalidResponse)
	}
	jsonrpc, err := localString(root, "jsonrpc", false)
	if err != nil || jsonrpc != "2.0" {
		return nil, localError(BridgeSourceRPCInvalidResponse)
	}
	idNode, err := localRequiredNode(root, "id")
	if err != nil {
		return nil, localError(BridgeSourceRPCInvalidResponse)
	}
	idNumber, ok := idNode.value.(json.Number)
	if !ok || idNumber.String() != "1" {
		return nil, localError(BridgeSourceRPCInvalidResponse)
	}
	if value, present := localObjectValue(root, "error"); present && value != nil {
		return nil, localError(BridgeSourceRPCInvalidResponse)
	}
	if _, present := localObjectValue(root, "result"); !present {
		return nil, localError(BridgeSourceRPCInvalidResponse)
	}
	return root, nil
}

func localRPCResultNode(root *bridgeJSONNode) (*bridgeJSONNode, error) {
	return localRequiredNode(root, "result")
}

func localHexBytesFromProvider(value string) ([]byte, error) {
	bytes, err := localCanonicalHexBytes(value, true)
	if err != nil {
		return nil, err
	}
	return bytes, nil
}

func mustLocalRPCResult(root *bridgeJSONNode) *bridgeJSONNode {
	result, _ := localRPCResultNode(root)
	if result == nil {
		return &bridgeJSONNode{}
	}
	return result
}

func localScalarString(node *bridgeJSONNode) string {
	if node == nil {
		return ""
	}
	value, _ := node.value.(string)
	return value
}
