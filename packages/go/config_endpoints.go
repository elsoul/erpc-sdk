package erpc

// The settings of one endpoint, the checks on its URL, and the form in which an
// endpoint may be printed.

import (
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
)

// RPCEndpointConfig selects a caller-owned JSON-RPC endpoint.
//
// HTTPURL is the complete HTTP(S) request target. Its path and query are
// preserved exactly; the SDK does not add an eRPC route or API-key query
// parameter. WebSocketURL is an independent subscription target. Headers are
// scoped to this endpoint's HTTP requests.
type RPCEndpointConfig struct {
	HTTPURL      string
	WebSocketURL string
	Headers      http.Header
}

// RpcEndpointConfig is retained as a spelling-compatible alias for callers
// that use the initialism's mixed-case form.
type RpcEndpointConfig = RPCEndpointConfig

type resolvedRPCEndpointConfig struct {
	httpURL           *url.URL
	webSocketURL      *url.URL
	headers           http.Header
	redactionVariants []string
}

func resolveSealedRPCEndpoint(config *RPCEndpointConfig, namespace string) (*resolvedRPCEndpointConfig, error) {
	if config == nil {
		return nil, nil
	}
	if config.WebSocketURL != "" {
		return nil, sdkError(ErrorConfig, namespace+" does not support WebSocket URLs")
	}
	httpURL, err := parseDirectEndpoint(config.HTTPURL, false, namespace+" HTTPURL")
	if err != nil {
		return nil, err
	}
	headers := config.Headers.Clone()
	if headers == nil {
		headers = make(http.Header)
	}
	return &resolvedRPCEndpointConfig{
		httpURL:           httpURL,
		headers:           headers,
		redactionVariants: directRedactionVariants(httpURL, nil, headers),
	}, nil
}

func resolveSuiGRPCWebEndpoint(config *SuiGRPCWebEndpointConfig, namespace string) (*resolvedSuiGRPCWebEndpoint, error) {
	if config == nil {
		return nil, nil
	}
	baseURL, err := parseDirectEndpoint(config.BaseURL, false, namespace+" BaseURL")
	if err != nil {
		return nil, err
	}
	headers := config.Headers.Clone()
	if headers == nil {
		headers = make(http.Header)
	}
	return &resolvedSuiGRPCWebEndpoint{
		baseURL:    baseURL,
		headers:    headers,
		redactions: directRedactionVariants(baseURL, nil, headers),
	}, nil
}

func resolveRPCEndpoint(config *RPCEndpointConfig, namespace string) (*resolvedRPCEndpointConfig, error) {
	if config == nil {
		return nil, nil
	}
	httpURL, err := parseDirectEndpoint(config.HTTPURL, false, namespace+" HTTPURL")
	if err != nil {
		return nil, err
	}
	var webSocketURL *url.URL
	if config.WebSocketURL != "" {
		webSocketURL, err = parseDirectEndpoint(config.WebSocketURL, true, namespace+" WebSocketURL")
		if err != nil {
			return nil, err
		}
	}
	headers := config.Headers.Clone()
	if headers == nil {
		headers = make(http.Header)
	}
	return &resolvedRPCEndpointConfig{
		httpURL: httpURL, webSocketURL: webSocketURL, headers: headers,
		redactionVariants: directRedactionVariants(httpURL, webSocketURL, headers),
	}, nil
}

func parseDirectEndpoint(value string, websocket bool, label string) (*url.URL, error) {
	input := strings.TrimSpace(value)
	if input == "" || strings.Contains(input, "#") {
		return nil, sdkError(ErrorConfig, label+" must be an absolute URL")
	}
	separator := strings.Index(input, "://")
	if separator <= 0 {
		return nil, sdkError(ErrorConfig, label+" must be an absolute URL")
	}
	allowedScheme := map[string]bool{"http": true, "https": true}
	message := "HTTP(S)"
	if websocket {
		allowedScheme = map[string]bool{"ws": true, "wss": true}
		message = "WS(S)"
	}
	if !allowedScheme[strings.ToLower(input[:separator])] {
		return nil, sdkError(ErrorConfig, label+" must be an absolute "+message+" URL")
	}
	authority := input[separator+3:]
	if end := strings.IndexAny(authority, "/?#"); end >= 0 {
		authority = authority[:end]
	}
	if authority == "" || strings.Contains(authority, "@") {
		return nil, sdkError(ErrorConfig, label+" must be an absolute "+message+" URL")
	}
	u, err := url.Parse(input)
	if err != nil || u.Host == "" || u.Hostname() == "" || u.User != nil {
		return nil, sdkError(ErrorConfig, label+" must be an absolute "+message+" URL")
	}
	if !allowedScheme[strings.ToLower(u.Scheme)] {
		return nil, sdkError(ErrorConfig, label+" must be an absolute "+message+" URL")
	}
	return u, nil
}

func parseEndpoint(value string, localHTTPOnly bool) (*url.URL, error) {
	u, err := url.Parse(value)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, sdkError(ErrorConfig, "endpoint must be an absolute HTTP(S) URL")
	}
	local := u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1"
	if localHTTPOnly && u.Scheme != "https" && !local {
		return nil, sdkError(ErrorConfig, "endpoint must use HTTPS except on localhost")
	}
	u.RawQuery = ""
	u.Fragment = ""
	u.Path = strings.TrimRight(u.Path, "/")
	return u, nil
}

func parseC1HostedEndpoint(value, namespace string) (*url.URL, error) {
	input := strings.TrimSpace(value)
	separator := strings.Index(input, "://")
	if input == "" || separator <= 0 || strings.Contains(input, "#") {
		return nil, sdkError(ErrorConfig, namespace+" must be an absolute HTTP(S) URL")
	}
	if !strings.EqualFold(input[:separator], "http") && !strings.EqualFold(input[:separator], "https") {
		return nil, sdkError(ErrorConfig, namespace+" must be an absolute HTTP(S) URL")
	}
	authority := input[separator+3:]
	if end := strings.IndexAny(authority, "/?#"); end >= 0 {
		authority = authority[:end]
	}
	if authority == "" || strings.Contains(authority, "@") {
		return nil, sdkError(ErrorConfig, namespace+" must be an absolute HTTP(S) URL")
	}
	u, err := url.Parse(input)
	if err != nil || u.Host == "" || u.Hostname() == "" || u.User != nil {
		return nil, sdkError(ErrorConfig, namespace+" must be an absolute HTTP(S) URL")
	}
	u.RawQuery = ""
	u.ForceQuery = false
	u.Fragment = ""
	u.RawFragment = ""
	u.Path = strings.TrimRight(u.Path, "/")
	return u, nil
}

func parseGeneratedHostedEndpoint(value, clientContractID, namespace string) (*url.URL, error) {
	if value == "" {
		generated, err := generatedC1PublicDefault(clientContractID)
		if err != nil {
			// Later-cohort projection facts may be refreshed after this source
			// lane. Keep existing clients constructible while the sibling is
			// unavailable; an explicit endpoint still validates normally.
			return nil, nil
		}
		value = generated
	}
	return parseC1HostedEndpoint(value, namespace)
}

func publicEndpointURL(endpoint *url.URL) string {
	if endpoint == nil {
		return ""
	}
	public := *endpoint
	public.RawQuery = ""
	public.ForceQuery = false
	public.Fragment = ""
	public.RawFragment = ""
	public.User = nil
	return public.String()
}

func unavailableEndpoint(namespace string) *url.URL {
	safeNamespace := strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '.' || r == '_' || r == '-' {
			return r
		}
		return '-'
	}, namespace)
	return &url.URL{Scheme: "https", Host: "unconfigured.invalid", Path: "/" + safeNamespace}
}

func (endpoint RPCEndpointConfig) String() string {
	webSocket := ""
	if strings.TrimSpace(endpoint.WebSocketURL) != "" {
		webSocket = publicOriginEndpoint(endpoint.WebSocketURL)
	}
	return fmt.Sprintf("RPCEndpointConfig{HTTPURL:%q, WebSocketURL:%q, HeaderNames:%q}",
		publicOriginEndpoint(endpoint.HTTPURL), webSocket, headerNames(endpoint.Headers))
}

func (endpoint RPCEndpointConfig) GoString() string { return endpoint.String() }

// Format writes the text of String for every fmt verb.
func (endpoint RPCEndpointConfig) Format(state fmt.State, verb rune) {
	formatText(state, verb, endpoint.String())
}

// printedOrigin prints an endpoint without its path, which may hold a key. An
// empty endpoint stays empty.
func printedOrigin(value string) string {
	if value == "" {
		return ""
	}
	return publicOriginEndpoint(value)
}

func publicOriginEndpoint(value string) string {
	u, err := url.Parse(strings.TrimSpace(value))
	if err != nil || u.Host == "" || u.Scheme == "" {
		return "[REDACTED]"
	}
	return c1OriginRoot(u)
}

func c1RPCEndpointString(endpoint *RPCEndpointConfig) string {
	if endpoint == nil {
		return "<nil>"
	}
	return endpoint.String()
}

func suiGRPCWebString(endpoint *SuiGRPCWebEndpointConfig) string {
	if endpoint == nil {
		return "<nil>"
	}
	return fmt.Sprintf("SuiGRPCWebEndpointConfig{BaseURL:%q, HeaderNames:%q}", publicOriginEndpoint(endpoint.BaseURL), headerNames(endpoint.Headers))
}

func headerNames(headers http.Header) []string {
	if len(headers) == 0 {
		return nil
	}
	names := make([]string, 0, len(headers))
	for name := range headers {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

func endpointPath(base *url.URL, suffix string) *url.URL {
	u := *base
	u.Path = strings.TrimRight(base.Path, "/") + "/" + strings.TrimLeft(suffix, "/")
	return &u
}
