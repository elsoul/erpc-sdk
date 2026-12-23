package erpc

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
	"unicode"
)

const (
	failureBodyLimit   = 64 << 10
	failureBodyWait    = time.Second
	failureReasonLimit = 300
)

// failureReason reads {message}, {error: text}, and {error: {message}}.
func failureReason(body []byte) string {
	var answer struct {
		Error   json.RawMessage `json:"error"`
		Message any             `json:"message"`
	}
	if json.Unmarshal(body, &answer) != nil {
		return ""
	}
	var nested struct {
		Message string `json:"message"`
	}
	if json.Unmarshal(answer.Error, &nested) == nil && nested.Message != "" {
		return nested.Message
	}
	var text string
	if json.Unmarshal(answer.Error, &text) == nil && text != "" {
		return text
	}
	text, _ = answer.Message.(string)
	return text
}

// httpError describes an answer whose status is not a success. The status is
// known, so the text that explains it is read only for a moment.
func httpError(ctx context.Context, response *http.Response, variants []string) error {
	result := &Error{Kind: ErrorHTTP, Message: "request failed", Status: response.StatusCode}
	if seconds, err := strconv.ParseUint(response.Header.Get("Retry-After"), 10, 30); err == nil {
		result.RetryAfter = time.Duration(seconds) * time.Second
	}
	if response.Body == nil {
		return result
	}
	readContext, cancel := context.WithTimeout(ctx, failureBodyWait)
	defer cancel()
	body, err := suiReadBody(readContext, response.Body, failureBodyLimit)
	if err != nil {
		return result
	}
	reason := strings.TrimPrefix(strings.TrimPrefix(redactString(failureReason(body), variants), "\u26a0"), "\ufe0f")
	reason = strings.Join(strings.FieldsFunc(reason, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r)
	}), " ")
	if runes := []rune(reason); len(runes) > failureReasonLimit {
		reason = string(runes[:failureReasonLimit])
	}
	if reason != "" {
		result.Reason = reason
		result.Message += ": " + reason
	}
	return result
}

// sendError describes why a request got no answer. After net/http repeated it, err
// belongs to the last attempt, but the endpoint may have received the first one.
func sendError(request *http.Request, err error) error {
	if repeats, _ := request.Context().Value(repeatsKey{}).(*atomic.Int32); repeats != nil && repeats.Load() > 0 {
		err = io.ErrUnexpectedEOF
	}
	return transportError(err, "unable to reach ERPC")
}

// transportError keeps only the reason. The error of net/http names the request
// URL, which can hold a credential.
func transportError(err error, message string) error {
	var dns *net.DNSError
	var certificate *tls.CertificateVerificationError
	var record tls.RecordHeaderError
	var operation *net.OpError
	known := func(reason, text string) error {
		return &Error{Kind: ErrorTransport, Message: message + ": " + text, Reason: reason}
	}
	switch {
	case errors.As(err, &dns):
		return known("dns", "the host name was not found")
	case errors.Is(err, syscall.ECONNREFUSED):
		return known("refused", "the connection was refused")
	case errors.Is(err, syscall.ENETUNREACH), errors.Is(err, syscall.EHOSTUNREACH):
		return known("unreachable", "the network is unreachable")
	case errors.As(err, &certificate), errors.As(err, &record), errors.Is(err, http.ErrSchemeMismatch),
		// crypto/tls reports an alert this way.
		errors.As(err, &operation) && (operation.Op == "remote error" || operation.Op == "local error"):
		return known("tls", "the TLS connection failed")
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF),
		errors.Is(err, syscall.ECONNRESET), errors.Is(err, syscall.EPIPE),
		// net/http does not export these. The last two are HTTP/2: a reset of one
		// request, and the end of the connection.
		strings.HasSuffix(err.Error(), "server closed idle connection"),
		strings.Contains(err.Error(), "stream error: "), strings.Contains(err.Error(), " GOAWAY"):
		return known("closed", "the connection was closed before the answer was complete")
	}
	return sdkError(ErrorTransport, message)
}
