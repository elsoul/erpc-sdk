package erpc

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const SuiGRPCWebContentType = "application/grpc-web+proto"

var (
	errSuiBodyLimit = errors.New("sui response body limit")
	errSuiBodyRead  = errors.New("sui response body read")
)

type SuiGRPCWebEndpointConfig struct {
	BaseURL string
	Headers http.Header
}

func (config SuiGRPCWebEndpointConfig) String() string {
	return config.display()
}

func (config SuiGRPCWebEndpointConfig) GoString() string {
	return config.display()
}

// Format writes the text of String for every fmt verb.
func (config SuiGRPCWebEndpointConfig) Format(state fmt.State, verb rune) {
	formatText(state, verb, config.String())
}

func (config SuiGRPCWebEndpointConfig) display() string {
	origin := ""
	if endpoint, err := url.Parse(config.BaseURL); err == nil {
		origin = c1OriginRoot(endpoint)
	}
	headerNames := make([]string, 0, len(config.Headers))
	for name := range config.Headers {
		headerNames = append(headerNames, name)
	}
	sort.Strings(headerNames)
	return fmt.Sprintf("SuiGRPCWebEndpointConfig{BaseURL:%q, HeaderNames:%q}", origin, headerNames)
}

type resolvedSuiGRPCWebEndpoint struct {
	baseURL    *url.URL
	headers    http.Header
	redactions []string
}

type suiGRPCWebTransport struct {
	requestPrefix        hidden[*url.URL]
	publicEndpoint       string
	headers              hidden[http.Header]
	client               *http.Client
	timeout              time.Duration
	unavailableNamespace string
	facts                c1MethodFacts
	redactions           hidden[[]string]
	nextID               atomic.Uint64
}

func newSuiGRPCWebTransport(config resolvedConfig, hostedEndpoint *url.URL, direct *resolvedSuiGRPCWebEndpoint) *suiGRPCWebTransport {
	transport := &suiGRPCWebTransport{timeout: config.timeout}
	if direct != nil {
		transport.requestPrefix = hide(cloneURL(direct.baseURL))
		transport.publicEndpoint = c1OriginRoot(direct.baseURL)
		transport.headers = hide(direct.headers.Clone())
		transport.redactions = hide(directRedactionVariants(direct.baseURL, nil, direct.headers))
		transport.client = c1NoRedirectHTTPClient(config.httpClient)
	} else if strings.TrimSpace(config.apiKey) != "" && hostedEndpoint != nil {
		apiKey := strings.TrimSpace(config.apiKey)
		headers := config.headers.Clone()
		deleteHeaderFold(headers, "Authorization")
		headers.Set("Authorization", "Bearer "+apiKey)
		transport.requestPrefix = hide(cloneURL(hostedEndpoint))
		transport.publicEndpoint = c1OriginRoot(hostedEndpoint)
		transport.headers = hide(headers)
		transport.redactions = hide(hostedRedactionVariants(apiKey, config.headers, hostedEndpoint))
		transport.client = c1NoRedirectHTTPClient(config.httpClient)
	} else {
		transport.unavailableNamespace = "sui.grpc"
		transport.client = config.httpClient
	}
	facts, err := generatedC1Facts("sui-unary3")
	if err == nil {
		transport.facts = facts
	}
	transport.nextID.Store(0)
	return transport
}

func (transport *suiGRPCWebTransport) ensureConfigured() error {
	if transport.unavailableNamespace != "" {
		return notConfiguredError(transport.unavailableNamespace)
	}
	if transport.requestPrefix.get() == nil || transport.client == nil || len(transport.facts.methods) == 0 {
		return sdkError(ErrorConfig, "Sui RPC facts are unavailable")
	}
	if !c1HeadersValid(transport.headers.get()) {
		return sdkError(ErrorConfig, "HTTP headers are invalid")
	}
	return nil
}

func suiJoinPath(prefix *url.URL, methodPath string) *url.URL {
	result := *prefix
	encodedPrefix := strings.TrimRight(prefix.EscapedPath(), "/")
	encodedPath := encodedPrefix + "/" + strings.TrimLeft(methodPath, "/")
	result.Path = strings.TrimRight(prefix.Path, "/") + "/" + strings.TrimLeft(methodPath, "/")
	result.RawPath = encodedPath
	return &result
}

// request calls one of the three methods with a projected result. A gRPC status
// other than 0 is an invalid response there.
func (transport *suiGRPCWebTransport) request(ctx context.Context, publicName string, frame []byte) ([]byte, error) {
	if err := transport.ensureConfigured(); err != nil {
		return nil, err
	}
	methodPath, ok := transport.facts.methods[publicName]
	if !ok {
		return nil, sdkError(ErrorConfig, "Sui method is not in the accepted named-read contract")
	}
	return transport.post(ctx, methodPath, frame, false)
}

// post sends one request frame and returns the response message. With
// raisesStatus, a gRPC status other than 0 is the server's error.
func (transport *suiGRPCWebTransport) post(ctx context.Context, methodPath string, frame []byte, raisesStatus bool) ([]byte, error) {
	if err := transport.ensureConfigured(); err != nil {
		return nil, err
	}
	if len(frame) > suiMaxRequestBytes {
		return nil, suiRequestTooLarge()
	}
	endpoint := suiJoinPath(transport.requestPrefix.get(), methodPath)
	requestContext, cancel := context.WithTimeout(ctx, transport.timeout)
	defer cancel()
	if err := requestContext.Err(); err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(requestContext, http.MethodPost, endpoint.String(), bytes.NewReader(frame))
	if err != nil {
		return nil, sdkError(ErrorConfig, "unable to create Sui request")
	}
	request.Header = transport.headers.get().Clone()
	if request.Header == nil {
		request.Header = make(http.Header)
	}
	deleteHeaderFold(request.Header, "Content-Type")
	deleteHeaderFold(request.Header, "Accept")
	deleteHeaderFold(request.Header, "X-Grpc-Web")
	request.Header.Set("Content-Type", SuiGRPCWebContentType)
	request.Header.Set("Accept", SuiGRPCWebContentType)
	request.Header.Set("X-Grpc-Web", "1")
	response, err := transport.client.Do(request)
	if err != nil {
		if requestContext.Err() != nil {
			return nil, requestContext.Err()
		}
		return nil, sdkError(ErrorTransport, "unable to reach ERPC")
	}
	if response.Body == nil {
		return nil, bitcoinInvalidResponse()
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, &Error{Kind: ErrorHTTP, Message: "request failed", Status: response.StatusCode}
	}
	contentTypes := response.Header.Values("Content-Type")
	if len(contentTypes) != 1 || contentTypes[0] != SuiGRPCWebContentType {
		return nil, bitcoinInvalidResponse()
	}
	body, err := suiReadBody(requestContext, response.Body, suiMaxResponseBytes)
	if err != nil {
		if requestContext.Err() != nil {
			return nil, requestContext.Err()
		}
		if err == errSuiBodyRead {
			return nil, sdkError(ErrorTransport, "unable to read Sui response")
		}
		return nil, bitcoinInvalidResponse()
	}
	// A server that fails before the first frame may send the status as HTTP headers.
	if code := response.Header.Values("Grpc-Status"); raisesStatus && len(body) == 0 && len(code) > 0 {
		return nil, transport.statusError(suiStatus{code: strings.Join(code, ", "), message: response.Header.Get("Grpc-Message")})
	}
	payload, status, err := suiDecodeFrames(body)
	if err != nil {
		return nil, err
	}
	if raisesStatus && status.code != "0" {
		return nil, transport.statusError(status)
	}
	if payload == nil || status.code != "0" {
		return nil, bitcoinInvalidResponse()
	}
	return payload, nil
}

type suiStatus struct{ code, message string }

// statusError returns the server's error, or an invalid response when the
// status is no error number or the message is longer than a trailer may be.
func (transport *suiGRPCWebTransport) statusError(status suiStatus) error {
	code, err := strconv.ParseUint(status.code, 10, 31)
	if err != nil || status.code[0] == '0' || len(status.message) > suiMaxTrailerBytes {
		return bitcoinInvalidResponse()
	}
	message := status.message
	if decoded, err := url.PathUnescape(message); err == nil && utf8.ValidString(decoded) {
		message = decoded
	}
	return &Error{Kind: ErrorRPC, Code: int(code), Message: redactString(message, transport.redactions.get())}
}

type suiReadResult struct {
	count int
	err   error
}

func suiReadBody(ctx context.Context, body io.ReadCloser, maximum int64) ([]byte, error) {
	const chunkSize = 32 * 1024
	var output bytes.Buffer
	var total int64
	chunk := make([]byte, chunkSize)
	for {
		resultChannel := make(chan suiReadResult, 1)
		go func() { count, err := body.Read(chunk); resultChannel <- suiReadResult{count: count, err: err} }()
		select {
		case <-ctx.Done():
			_ = body.Close()
			return nil, ctx.Err()
		case result := <-resultChannel:
			if result.count > 0 {
				if result.count > len(chunk) || total > maximum-int64(result.count) {
					_ = body.Close()
					return nil, errSuiBodyLimit
				}
				total += int64(result.count)
				_, _ = output.Write(chunk[:result.count])
			}
			if result.err != nil {
				if result.err == io.EOF {
					return output.Bytes(), nil
				}
				return nil, errSuiBodyRead
			}
		}
	}
}

// suiDecodeFrames returns the response message, which is nil when the server
// sent only a status, and the status.
func suiDecodeFrames(body []byte) ([]byte, suiStatus, error) {
	var message []byte
	trailer := body
	if len(body) > 0 && body[0] == 0 {
		var err error
		if message, trailer, err = suiCutFrame(body); err != nil {
			return nil, suiStatus{}, err
		}
	}
	if len(trailer) == 0 || trailer[0] != 0x80 {
		return nil, suiStatus{}, bitcoinInvalidResponse()
	}
	trailer, rest, err := suiCutFrame(trailer)
	if err != nil || len(rest) != 0 || len(trailer) > suiMaxTrailerBytes {
		return nil, suiStatus{}, bitcoinInvalidResponse()
	}
	status, err := suiReadTrailer(trailer)
	return message, status, err
}

// suiCutFrame returns the content of the first frame and the bytes after it.
func suiCutFrame(body []byte) (content, rest []byte, err error) {
	if len(body) < 5 {
		return nil, nil, bitcoinInvalidResponse()
	}
	length := uint64(binary.BigEndian.Uint32(body[1:5]))
	body = body[5:]
	if length > uint64(len(body)) {
		return nil, nil, bitcoinInvalidResponse()
	}
	return body[:length], body[length:], nil
}

func suiReadTrailer(data []byte) (suiStatus, error) {
	text, terminated := strings.CutSuffix(string(data), "\r\n")
	if !terminated || !utf8.ValidString(text) {
		return suiStatus{}, bitcoinInvalidResponse()
	}
	var status suiStatus
	statusCount := 0
	for _, line := range strings.Split(text, "\r\n") {
		name, value, found := strings.Cut(line, ":")
		if !found || !suiValidTrailerName(name) || !suiValidTrailerValue(value) {
			return suiStatus{}, bitcoinInvalidResponse()
		}
		value = strings.Trim(value, " \t")
		switch name {
		case "grpc-status":
			statusCount++
			status.code = value
		case "grpc-message":
			status.message = value
		}
	}
	if statusCount != 1 {
		return suiStatus{}, bitcoinInvalidResponse()
	}
	return status, nil
}

func suiValidTrailerName(value string) bool {
	if value == "" {
		return false
	}
	for _, char := range value {
		if char >= 'a' && char <= 'z' || char >= '0' && char <= '9' {
			continue
		}
		switch char {
		case '!', '#', '$', '%', '&', '\'', '*', '+', '-', '.', '^', '_', '`', '|', '~':
		default:
			return false
		}
	}
	return true
}

func suiValidTrailerValue(value string) bool {
	for _, char := range value {
		if char != '\t' && (char < 0x20 || char == 0x7f) {
			return false
		}
	}
	return true
}
