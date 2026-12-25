package erpc

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
	"unicode"

	"github.com/gorilla/websocket"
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

// httpError describes an answer whose status is not a success. With rpcKey the request
// had an RPC key of ERPC.
func httpError(ctx context.Context, response *http.Response, variants []string, rpcKey bool) error {
	result := &Error{
		Kind: ErrorHTTP, Message: "request failed", Status: response.StatusCode,
		Reason: refusalReason(ctx, response, variants),
	}
	if seconds, err := strconv.ParseUint(response.Header.Get("Retry-After"), 10, 30); err == nil {
		result.RetryAfter = time.Duration(seconds) * time.Second
	}
	if result.Reason != "" {
		result.Message += ": " + result.Reason
	}
	result.adviseOnKey(rpcKey)
	return result
}

// adviseOnKey says what to check if ERPC did not accept the RPC key of a request. The
// REST APIs take an account key, and a caller's own node has its own credentials.
func (e *Error) adviseOnKey(rpcKey bool) {
	if rpcKey && e.Status == http.StatusUnauthorized {
		e.Message = strings.TrimRight(e.Message, ".") + "; check the RPC key"
	}
}

// refusalReason returns the text that explains a status, or an empty text. The status is
// known, so the text is read only for a moment.
func refusalReason(ctx context.Context, response *http.Response, variants []string) string {
	if response.Body == nil {
		return ""
	}
	readContext, cancel := context.WithTimeout(ctx, failureBodyWait)
	defer cancel()
	body, err := readBody(readContext, response, failureBodyLimit)
	if err != nil {
		return ""
	}
	return cleanReason(failureReason(body), variants)
}

// cleanReason returns what the server says, in one line and without credentials.
func cleanReason(text string, variants []string) string {
	reason := strings.TrimPrefix(strings.TrimPrefix(redactString(text, variants), "\u26a0"), "\ufe0f")
	reason = strings.Join(strings.FieldsFunc(reason, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r)
	}), " ")
	if runes := []rune(reason); len(runes) > failureReasonLimit {
		reason = string(runes[:failureReasonLimit])
	}
	return reason
}

const (
	closedMessage  = "ERPC WebSocket connection closed"
	connectMessage = "unable to connect to ERPC WebSocket"
	// timedOutText ends the message of a call that a time limit ended. (*Error).Is looks for it,
	// because a field for this would change a public type.
	timedOutText = ": the connection timed out"
)

var (
	// errConnectCanceled is the error of a WebSocket call that is canceled while it connects.
	errConnectCanceled = &Error{Kind: ErrorTransport, Message: connectMessage}
	// errConnectClosed marks a call that ends because the program closes the client meanwhile.
	errConnectClosed = &Error{Kind: ErrorTransport, Message: closedMessage}
)

// connectionError is the error of what ends with a WebSocket connection. cause is that of the
// last read. It holds the code and the reason if the server has closed the connection.
func connectionError(message string, cause error, secrets func() []string) *Error {
	result := &Error{Kind: ErrorTransport, Message: message}
	var frame *websocket.CloseError
	if !errors.As(cause, &frame) {
		return result
	}
	switch frame.Code {
	case websocket.CloseNoStatusReceived, websocket.CloseAbnormalClosure, websocket.CloseTLSHandshake:
		return result // They say how a connection has ended. A server cannot send them.
	}
	result.CloseCode = frame.Code
	result.Message += fmt.Sprintf(" with code %d", frame.Code)
	if reason := cleanReason(frame.Text, secrets()); reason != "" {
		result.Message += ": " + reason
	}
	return result
}

// connectError describes why there is no WebSocket connection. The endpoint refused it if
// there is a response. Only its status is kept, because its text can hold a credential.
// If ctx has ended, the error tells what ended it first.
func connectError(ctx context.Context, response *http.Response, err error, rpcKey bool) error {
	if response != nil && response.StatusCode != http.StatusSwitchingProtocols {
		result := &Error{Kind: ErrorTransport, Message: connectMessage, Status: response.StatusCode}
		result.adviseOnKey(rpcKey)
		return result
	}
	switch {
	case ctx.Err() == nil:
		return transportError(err, connectMessage)
	case context.Cause(ctx) == errConnectClosed:
		// Not this value itself: a program may cancel another call with the error of this one.
		return sdkError(ErrorTransport, errConnectClosed.Message)
	case ctx.Err() == context.Canceled:
		return errConnectCanceled
	default:
		return sdkError(ErrorTransport, connectMessage+timedOutText)
	}
}

// isTimeout says whether a time limit ended a call. net/http, the WebSocket library, and the
// caller's own HTTP client have limits that can end it before its context does. A name server
// that does not answer is not one of them: it has the reason "dns".
func isTimeout(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	// The Timeout of a url.Error sees only the error right below it, and an http.RoundTripper of
	// the caller may have wrapped the one that knows.
	for outer := (*url.Error)(nil); errors.As(err, &outer); {
		err = outer.Err
	}
	var limited net.Error
	var dns *net.DNSError
	return errors.As(err, &limited) && limited.Timeout() && !errors.As(err, &dns)
}

// sendError describes why a request got no answer. After net/http repeated it, err
// belongs to the last attempt, but the endpoint may have received the first one.
func sendError(request *http.Request, err error) error {
	if repeats, _ := request.Context().Value(repeatsKey{}).(*atomic.Int32); repeats != nil && repeats.Load() > 0 && !isTimeout(err) {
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
	case isTimeout(err):
		return sdkError(ErrorTransport, message+timedOutText)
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
