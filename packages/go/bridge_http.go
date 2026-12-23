package erpc

// Provider endpoints and configuration, and the bounded HTTP call to a provider.

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

func normalizeProviderEndpoint(value, fallback string) (*url.URL, error) {
	source := value
	if source == "" {
		source = fallback
	}
	if strings.TrimSpace(source) != source || source == "" || strings.ContainsAny(source, "?#") || !strings.Contains(source, "://") {
		return nil, bridgeError(BridgeInvalidArgument)
	}
	parsed, err := url.Parse(source)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || strings.Contains(parsed.Host, "@") {
		return nil, bridgeError(BridgeInvalidArgument)
	}
	if parsed.Scheme != "https" && parsed.Scheme != "http" {
		return nil, bridgeError(BridgeInvalidArgument)
	}
	if err := validateAuthority(parsed.Host); err != nil {
		return nil, err
	}
	hostname := strings.ToLower(parsed.Hostname())
	if parsed.Scheme == "http" && hostname != "localhost" && hostname != "127.0.0.1" && hostname != "::1" {
		return nil, bridgeError(BridgeInvalidArgument)
	}
	parsed.Path = strings.TrimRight(parsed.Path, "/")
	if parsed.Path == "" {
		parsed.Path = "/"
	}
	parsed.RawPath = ""
	return parsed, nil
}

func validateAuthority(authority string) error {
	if authority == "" || strings.ContainsAny(authority, " \t\r\n") {
		return bridgeError(BridgeInvalidArgument)
	}
	if authority[0] == '[' {
		close := strings.IndexByte(authority, ']')
		if close <= 1 {
			return bridgeError(BridgeInvalidArgument)
		}
		rest := authority[close+1:]
		if rest != "" {
			if rest[0] != ':' || len(rest) == 1 || !allDigits(rest[1:]) {
				return bridgeError(BridgeInvalidArgument)
			}
			if err := validatePort(rest[1:]); err != nil {
				return err
			}
		}
		return nil
	}
	if strings.Count(authority, ":") > 1 {
		return bridgeError(BridgeInvalidArgument)
	}
	if colon := strings.LastIndexByte(authority, ':'); colon >= 0 {
		if colon == 0 || colon == len(authority)-1 || !allDigits(authority[colon+1:]) {
			return bridgeError(BridgeInvalidArgument)
		}
		return validatePort(authority[colon+1:])
	}
	return nil
}

func allDigits(value string) bool {
	if value == "" {
		return false
	}
	for _, character := range value {
		if character < '0' || character > '9' {
			return false
		}
	}
	return true
}

func validatePort(value string) error {
	port, err := strconv.ParseUint(value, 10, 16)
	if err != nil || port > 65535 {
		return bridgeError(BridgeInvalidArgument)
	}
	return nil
}

func normalizeBridgeConfig(config MayanSwiftV2BridgeConfig) (normalizedBridgeConfig, error) {
	builder, err := normalizeProviderEndpoint(config.BuilderEndpoint, bridgeDefaultBuilderEndpoint)
	if err != nil {
		return normalizedBridgeConfig{}, err
	}
	explorer, err := normalizeProviderEndpoint(config.ExplorerEndpoint, bridgeDefaultExplorerEndpoint)
	if err != nil {
		return normalizedBridgeConfig{}, err
	}
	key := config.BuilderAPIKey
	if config.BuilderApiKey != "" {
		if key != "" && key != config.BuilderApiKey {
			return normalizedBridgeConfig{}, bridgeError(BridgeInvalidArgument)
		}
		key = config.BuilderApiKey
	}
	for _, character := range key {
		if character < 0x20 || character == 0x7f {
			return normalizedBridgeConfig{}, bridgeError(BridgeInvalidArgument)
		}
	}
	minimum := bridgeDefaultQuoteValidity
	if config.MinimumQuoteValiditySeconds != nil {
		minimum = *config.MinimumQuoteValiditySeconds
	}
	if minimum > 300 {
		return normalizedBridgeConfig{}, bridgeError(BridgeInvalidArgument)
	}
	timeout := config.Timeout
	if timeout == 0 {
		timeout = bridgeDefaultTimeout
	}
	if timeout <= 0 {
		return normalizedBridgeConfig{}, bridgeError(BridgeInvalidArgument)
	}
	baseClient := config.HTTPClient
	if config.HttpClient != nil {
		if baseClient != nil && baseClient != config.HttpClient {
			return normalizedBridgeConfig{}, bridgeError(BridgeInvalidArgument)
		}
		baseClient = config.HttpClient
	}
	if baseClient == nil {
		baseClient = http.DefaultClient
	}
	httpClient := noRedirectHTTPClient(baseClient)
	// net/http's default transport adds Accept-Encoding: gzip.  Clone a
	// standard transport so that the provider trace contains only the contract
	// headers and the caller's transport remains untouched.
	transportValue := httpClient.Transport
	if transportValue == nil {
		transportValue = http.DefaultTransport
	}
	if transport, ok := transportValue.(*http.Transport); ok && transport != nil {
		transportCopy := transport.Clone()
		transportCopy.DisableCompression = true
		httpClient.Transport = transportCopy
	}
	localBuild, err := normalizeMayanSwiftV2LocalBuildConfig(config.LocalBuild)
	if err != nil {
		return normalizedBridgeConfig{}, err
	}
	return normalizedBridgeConfig{builderEndpoint: builder, explorerEndpoint: explorer, builderAPIKey: key, allowBuild: config.AllowUnauthenticatedBuild, quoteValidity: minimum, timeout: timeout, httpClient: httpClient, localBuild: localBuild}, nil
}

type bridgeOperation uint8

const (
	bridgeQuoteOperation bridgeOperation = iota
	bridgeBuildOperation
	bridgeStatusOperation
)

type bridgeProviderResponse struct {
	text string
	root *bridgeJSONNode
}

// bridgeStopReason is the error of a call whose context has ended, and nil
// before that.
func bridgeStopReason(ctx context.Context) error {
	switch ctx.Err() {
	case nil:
		return nil
	case context.DeadlineExceeded:
		return bridgeError(BridgeTimeout)
	default:
		return bridgeError(BridgeAborted)
	}
}

func (c *MayanSwiftV2BridgeClient) providerJSON(ctx context.Context, endpoint *url.URL, method, body string, includeKey bool, operation bridgeOperation) (bridgeProviderResponse, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return bridgeProviderResponse{}, bridgeError(BridgeAborted)
	}
	requestContext, cancel := context.WithTimeout(ctx, c.config.get().timeout)
	defer cancel()
	// Whatever ends the caller's context, its deadline too, aborts the call.
	stopped := func() error {
		if ctx.Err() != nil {
			return bridgeError(BridgeAborted)
		}
		return bridgeStopReason(requestContext)
	}
	var reader io.Reader
	if body != "" {
		reader = strings.NewReader(body)
	}
	request, err := newRequest(requestContext, method, endpoint.String(), reader)
	if err != nil {
		return bridgeProviderResponse{}, bridgeError(BridgeProviderTransport)
	}
	request.Header.Set("Accept", "application/json")
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	if includeKey && c.config.get().builderAPIKey != "" {
		request.Header.Set("X-API-Key", c.config.get().builderAPIKey)
	}
	response, sendErr := c.config.get().httpClient.Do(request)
	if sendErr == nil && response.Body != nil {
		defer response.Body.Close()
	}
	if err := stopped(); err != nil {
		return bridgeProviderResponse{}, err
	}
	if sendErr != nil {
		return bridgeProviderResponse{}, bridgeError(BridgeProviderTransport)
	}
	if response.StatusCode >= 300 && response.StatusCode < 400 {
		return bridgeProviderResponse{}, bridgeError(BridgeProviderTransport)
	}
	if operation == bridgeStatusOperation && response.StatusCode == http.StatusNotFound {
		return bridgeProviderResponse{}, bridgeError(BridgeStatusNotFound)
	}
	if operation == bridgeBuildOperation && (response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden) {
		return bridgeProviderResponse{}, bridgeError(BridgeProviderAuthRequired)
	}
	if response.Body == nil {
		return bridgeProviderResponse{}, bridgeError(BridgeProviderTransport)
	}
	if response.StatusCode != http.StatusOK && response.StatusCode != http.StatusCreated {
		return bridgeProviderResponse{}, bridgeHTTPError(BridgeProviderHTTP, response.StatusCode)
	}
	data, readErr := io.ReadAll(io.LimitReader(response.Body, bridgeMaxResponseBytes+1))
	if err := stopped(); err != nil {
		return bridgeProviderResponse{}, err
	}
	if readErr != nil {
		return bridgeProviderResponse{}, bridgeError(BridgeProviderTransport)
	}
	if len(data) > bridgeMaxResponseBytes {
		return bridgeProviderResponse{}, bridgeError(BridgeProviderInvalidResponse)
	}
	text := string(data)
	root, parseErr := parseBridgeJSON(text)
	if parseErr != nil {
		return bridgeProviderResponse{}, parseErr
	}
	return bridgeProviderResponse{text: text, root: root}, nil
}
