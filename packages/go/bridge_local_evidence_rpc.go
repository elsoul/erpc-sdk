package erpc

// The bounded source RPC call that evidence is read with.

import (
	"context"
	"encoding/json"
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
		return localRPCConfig{}, bridgeError(BridgeLocalRPCRequired)
	}
	var endpoint *RPCEndpointConfig
	if facts.sourceChainID == bridgeEthereumChainID {
		endpoint = runtime.client.config.get().localBuild.EthereumRPC
	} else {
		endpoint = runtime.client.config.get().localBuild.SolanaRPC
	}
	if endpoint == nil || endpoint.HTTPURL == "" {
		return localRPCConfig{}, bridgeError(BridgeLocalRPCRequired)
	}
	parsed, err := url.Parse(endpoint.HTTPURL)
	if err != nil || parsed.Host == "" || parsed.User != nil || (strings.ToLower(parsed.Scheme) != "http" && strings.ToLower(parsed.Scheme) != "https") {
		return localRPCConfig{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	if parsed.Path == "" {
		parsed.Path = "/"
	}
	parsed.RawPath = ""
	return localRPCConfig{Endpoint: parsed, Headers: endpoint.Headers.Clone()}, nil
}

func localRPCRequestBody(method, params string) string {
	return `{"jsonrpc":"2.0","id":1,"method":` + strconv.Quote(method) + `,"params":` + params + `}`
}

// localRPCRequest returns the result of one call.
func localRPCRequest(ctx context.Context, runtime *mayanSwiftV2LocalRuntime, config localRPCConfig, method, params string) (*bridgeJSONNode, error) {
	if runtime == nil || runtime.client == nil || runtime.client.config.get().httpClient == nil {
		return nil, bridgeError(BridgeSourceRPCTransport)
	}
	if ctx == nil {
		ctx = context.Background()
	}
	requestContext, cancel := context.WithTimeout(ctx, runtime.client.config.get().timeout)
	defer cancel()
	body := localRPCRequestBody(method, params)
	request, err := newRequest(requestContext, http.MethodPost, config.Endpoint.String(), strings.NewReader(body))
	if err != nil {
		return nil, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Content-Type", "application/json")
	for name, values := range config.Headers {
		for _, value := range values {
			request.Header.Add(name, value)
		}
	}
	response, err := localSend(ctx, runtime.client.config.get().httpClient, request, BridgeSourceRPCTransport)
	if err != nil {
		return nil, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if response.Body != nil {
			_ = response.Body.Close()
		}
		return nil, bridgeError(BridgeSourceRPCTransport)
	}
	_, root, err := localReadObject(requestContext, response, BridgeSourceRPCTransport, BridgeSourceRPCInvalidResponse)
	if err != nil {
		return nil, err
	}
	jsonrpc, err := bridgeProviderString(root, "jsonrpc", false)
	if err != nil || jsonrpc != "2.0" {
		return nil, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	idNode, err := bridgeRequiredNode(root, "id")
	if err != nil {
		return nil, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	idNumber, ok := idNode.value.(json.Number)
	if !ok || idNumber.String() != "1" {
		return nil, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	if value, present := bridgeObjectValue(root, "error"); present && value != nil {
		return nil, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	result, present := bridgeObjectNode(root, "result")
	if !present {
		return nil, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	return result, nil
}

func localScalarString(node *bridgeJSONNode) string {
	if node == nil {
		return ""
	}
	value, _ := node.value.(string)
	return value
}
