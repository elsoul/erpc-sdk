package erpc

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// ErrorKind identifies an SDK failure without exposing request credentials.
type ErrorKind string

const (
	ErrorConfig          ErrorKind = "config"
	ErrorTransport       ErrorKind = "transport"
	ErrorHTTP            ErrorKind = "http"
	ErrorRPC             ErrorKind = "rpc"
	ErrorInvalidResponse ErrorKind = "invalid_response"
	ErrorBatchPolicy     ErrorKind = "batch_policy"
	ErrorNotConfigured   ErrorKind = "not_configured"
)

// Error is the credential-safe error returned by the SDK.
type Error struct {
	Kind    ErrorKind
	Message string
	// Status is the HTTP status of an ErrorHTTP, and of an ErrorTransport if the endpoint
	// refused a WebSocket connection with it. It is 0 for all other errors.
	Status int
	Code   int
	Data   json.RawMessage
	// Namespace identifies the unavailable SDK namespace for ErrorNotConfigured.
	// It is empty for all other error kinds.
	Namespace string
	// Reason explains an ErrorHTTP or an ErrorTransport, and is empty if it is
	// not known. For ErrorHTTP it is what the endpoint said, with credentials
	// redacted. For ErrorTransport it is "dns", "refused", "unreachable",
	// "closed", or "tls". After "dns" and "refused" the request was not sent.
	// After "closed" the endpoint may have received it.
	Reason string
	// RetryAfter is how long the endpoint asks to wait before another request.
	RetryAfter time.Duration
	// CloseCode is the code with which the server closed a WebSocket connection, such as
	// 1008 if it does not allow the connection any more. Message has the reason that came
	// with it. It is 0 for all other errors.
	CloseCode int
}

// Error returns the message with the HTTP status or the JSON-RPC code, if there is one.
func (e *Error) Error() string {
	switch {
	case e.Status != 0:
		return fmt.Sprintf("erpc: %s (HTTP %d)", e.Message, e.Status)
	case e.Code != 0:
		return fmt.Sprintf("erpc: %s (RPC %d)", e.Message, e.Code)
	default:
		return "erpc: " + e.Message
	}
}

// Is lets the normal end of a subscription match io.EOF, as Subscription.Next says. The error
// of a WebSocket call that is canceled while it connects matches context.Canceled, and that of
// a call that a time limit ended matches context.DeadlineExceeded.
func (e *Error) Is(target error) bool {
	switch e {
	case nil:
		return false
	case errSubscriptionEnded:
		return target == io.EOF
	case errConnectCanceled:
		return target == context.Canceled
	default:
		return target == context.DeadlineExceeded && e.Kind == ErrorTransport && e.CloseCode == 0 && strings.HasSuffix(e.Message, timedOutText)
	}
}

func sdkError(kind ErrorKind, message string) error {
	return &Error{Kind: kind, Message: message}
}

func notConfiguredError(namespace string) error {
	return &Error{
		Kind: ErrorNotConfigured, Namespace: namespace,
		Message: fmt.Sprintf("ERPC namespace %q is not configured", namespace),
	}
}

func redactJSONWithVariants(raw json.RawMessage, variants []string) json.RawMessage {
	if len(raw) == 0 {
		return nil
	}
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return json.RawMessage(`"[REDACTED]"`)
	}
	value = redactJSONValueWithVariants(value, variants, 0)
	encoded, err := json.Marshal(value)
	if err != nil {
		return json.RawMessage(`"[REDACTED]"`)
	}
	return encoded
}

func redactJSONValueWithVariants(value any, variants []string, depth int) any {
	if depth >= 32 {
		return "[REDACTED]"
	}
	switch typed := value.(type) {
	case string:
		return redactString(typed, variants)
	case []any:
		for i, item := range typed {
			typed[i] = redactJSONValueWithVariants(item, variants, depth+1)
		}
		return typed
	case map[string]any:
		redacted := make(map[string]any, len(typed))
		for key, item := range typed {
			redacted[redactString(key, variants)] = redactJSONValueWithVariants(item, variants, depth+1)
		}
		return redacted
	default:
		return value
	}
}

func credentialVariants(credential string) []string {
	if credential == "" {
		return nil
	}
	values := make(map[string]struct{}, 3)
	add := func(value string) {
		if value != "" {
			values[value] = struct{}{}
		}
	}
	add(credential)
	add(url.QueryEscape(credential))
	add(url.PathEscape(credential))
	return sortedVariants(values)
}

// loginVariants lists the spellings of the user name and the password of a URL, and of
// both in the header with which net/http sends them.
func loginVariants(endpoint *url.URL) []string {
	if endpoint.User == nil {
		return nil
	}
	name := endpoint.User.Username()
	password, _ := endpoint.User.Password()
	header := base64.StdEncoding.EncodeToString([]byte(name + ":" + password))
	return slices.Concat(credentialVariants(name), credentialVariants(password), credentialVariants(header))
}

// unboundedVariantLength is the length from which a value is redacted inside a
// longer word too. A shorter one is redacted only where it stands alone.
const unboundedVariantLength = 8

// directRedactions holds the list of directRedactionVariants for a transport, and
// builds it when an error first needs it.
func directRedactions(httpURL, webSocketURL *url.URL, headers map[string][]string) hidden[[]string] {
	return sync.OnceValue(func() []string { return directRedactionVariants(httpURL, webSocketURL, headers) })
}

// directRedactionVariants lists every spelling of the path, query and header
// values of a caller-owned endpoint, any of which may be a credential.
func directRedactionVariants(httpURL, webSocketURL *url.URL, headers map[string][]string) []string {
	values := make(map[string]struct{})
	add := func(value string) {
		if value == "" {
			return
		}
		values[value] = struct{}{}
	}
	collectURLValues := func(endpoint *url.URL) {
		if endpoint == nil {
			return
		}
		for _, segment := range strings.Split(endpoint.EscapedPath(), "/") {
			add(segment)
			if decoded, err := url.PathUnescape(segment); err == nil {
				add(decoded)
			}
		}
		for _, component := range strings.Split(endpoint.RawQuery, "&") {
			if component == "" {
				continue
			}
			rawValue := component
			if separator := strings.IndexByte(component, '='); separator >= 0 {
				rawValue = component[separator+1:]
			}
			add(rawValue)
			if decoded, err := url.QueryUnescape(rawValue); err == nil {
				add(decoded)
			}
		}
	}
	collectURLValues(httpURL)
	collectURLValues(webSocketURL)
	for name, valuesForName := range headers {
		for _, value := range valuesForName {
			// The HTTP client sends the value without the spaces around it.
			add(strings.TrimSpace(value))
			if strings.EqualFold(name, "cookie") { // An error can repeat one of them.
				for cookie := range strings.SplitSeq(value, ";") {
					add(strings.TrimSpace(cookie))
				}
			}
			parts := strings.Fields(value)
			if len(parts) < 2 {
				continue
			}
			switch strings.ToLower(name) {
			case "authorization", "proxy-authorization":
			default:
				if !strings.EqualFold(parts[0], "bearer") && !strings.EqualFold(parts[0], "basic") {
					continue
				}
			}
			credential := strings.Join(parts[1:], " ")
			add(credential)
			if strings.EqualFold(parts[0], "basic") {
				decoded, err := base64.StdEncoding.DecodeString(credential)
				if err != nil {
					continue
				}
				decodedText := string(decoded)
				add(decodedText)
				if separator := strings.IndexByte(decodedText, ':'); separator >= 0 {
					add(decodedText[:separator])
					add(decodedText[separator+1:])
				}
			}
		}
	}
	variants := make(map[string]struct{})
	for value := range values {
		for _, variant := range credentialVariants(value) {
			variants[variant] = struct{}{}
		}
	}
	return sortedVariants(variants)
}

func sortedVariants(values map[string]struct{}) []string {
	result := make([]string, 0, len(values))
	for value := range values {
		result = append(result, value)
	}
	sort.Slice(result, func(left, right int) bool {
		if len(result[left]) != len(result[right]) {
			return len(result[left]) > len(result[right])
		}
		return result[left] < result[right]
	})
	return result
}

func redactString(value string, variants []string) string {
	// Escaped text such as %3Dvalue hides where a word starts.
	wholeWords := !strings.ContainsAny(value, `%\`)
	for _, variant := range variants {
		// redactVariant treats only the hexadecimal digits in percent escapes as
		// case-insensitive; ordinary credential text retains its exact case.
		value = redactVariant(value, variant, wholeWords)
	}
	return value
}

func redactVariant(value, variant string, wholeWords bool) string {
	if variant == "" || len(value) < len(variant) {
		return value
	}
	var redacted strings.Builder
	redacted.Grow(len(value))
	for index := 0; index < len(value); {
		if end, ok := matchVariantAt(value, index, variant, wholeWords); ok {
			redacted.WriteString("[REDACTED]")
			index = end
			continue
		}
		redacted.WriteByte(value[index])
		index++
	}
	return redacted.String()
}

// matchVariantAt with wholeWords matches a variant under eight bytes only where
// it stands alone: a chain ID in a path, for example, also occurs inside revert
// data.
func matchVariantAt(value string, index int, variant string, wholeWords bool) (int, bool) {
	end := index + len(variant)
	if end > len(value) {
		return 0, false
	}
	if wholeWords && len(variant) < unboundedVariantLength && (index > 0 && isWordByte(value[index-1]) || end < len(value) && isWordByte(value[end])) {
		return 0, false
	}
	for variantIndex := 0; variantIndex < len(variant); {
		if variant[variantIndex] == '%' && variantIndex+2 < len(variant) &&
			isHexDigit(variant[variantIndex+1]) && isHexDigit(variant[variantIndex+2]) {
			if value[index+variantIndex] != '%' ||
				!equalHexDigit(value[index+variantIndex+1], variant[variantIndex+1]) ||
				!equalHexDigit(value[index+variantIndex+2], variant[variantIndex+2]) {
				return 0, false
			}
			variantIndex += 3
			continue
		}
		if value[index+variantIndex] != variant[variantIndex] {
			return 0, false
		}
		variantIndex++
	}
	return end, true
}

func isWordByte(value byte) bool {
	return value == '_' || value >= '0' && value <= '9' || value >= 'a' && value <= 'z' || value >= 'A' && value <= 'Z'
}

func equalHexDigit(left, right byte) bool {
	if left == right {
		return true
	}
	if left >= 'a' && left <= 'f' {
		left -= 'a' - 'A'
	}
	if right >= 'a' && right <= 'f' {
		right -= 'a' - 'A'
	}
	return left == right
}

func isHexDigit(value byte) bool {
	return value >= '0' && value <= '9' || value >= 'a' && value <= 'f' || value >= 'A' && value <= 'F'
}
