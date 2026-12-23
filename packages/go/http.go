package erpc

// What the HTTP transports share: requests, redirects, headers, query keys, and
// reading an answer.

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"unicode/utf8"
)

// repeatsKey is the context key of the number of times net/http asked to repeat a request.
type repeatsKey struct{}

// newRequest limits how often net/http repeats a request with a body. It has to repeat
// one that an HTTP/2 endpoint did not handle because it closes the connection, but after
// a reset with PROTOCOL_ERROR it repeats without a limit. It can ask for the body twice
// for one repeat, so this allows three repeats or more, and never more than six.
func newRequest(ctx context.Context, method, endpoint string, body io.Reader) (*http.Request, error) {
	repeats := new(atomic.Int32)
	request, err := http.NewRequestWithContext(context.WithValue(ctx, repeatsKey{}, repeats), method, endpoint, body)
	if err != nil || request.GetBody == nil {
		return request, err
	}
	again := request.GetBody
	request.GetBody = func() (io.ReadCloser, error) {
		if repeats.Add(1) > 6 {
			return nil, io.ErrUnexpectedEOF
		}
		return again()
	}
	return request, nil
}

// withoutRedirects copies a client so that a redirect answer is returned as it
// is. The supplied client is not changed.
func withoutRedirects(client *http.Client) *http.Client {
	if client == nil {
		client = &http.Client{}
	}
	copy := *client
	copy.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	return &copy
}

func noRedirectHTTPClient(client *http.Client) *http.Client {
	client = withoutRedirects(client)
	// A direct endpoint is the complete caller-selected target. Do not let a
	// supplied jar add ambient cookies to that target; explicit Cookie headers
	// remain on the request itself.
	client.Jar = nil
	return client
}

func cloneURL(endpoint *url.URL) *url.URL {
	if endpoint == nil {
		return nil
	}
	copy := *endpoint
	return &copy
}

// decodeResponse tells an answer that did not arrive in full from one that is
// not JSON.
func decodeResponse(ctx context.Context, body io.Reader, destination any) error {
	reader := &errorReader{reader: io.LimitReader(body, 16<<20)}
	switch err := json.NewDecoder(reader).Decode(destination); {
	case err == nil:
		return nil
	case reader.err == nil:
		return malformedJSON()
	case ctx.Err() != nil:
		return ctx.Err()
	default:
		return transportError(reader.err, "unable to read ERPC response")
	}
}

// errorReader keeps the error of a read, which encoding/json does not always return.
type errorReader struct {
	reader io.Reader
	err    error
}

func (r *errorReader) Read(buffer []byte) (int, error) {
	count, err := r.reader.Read(buffer)
	if err != nil && err != io.EOF {
		r.err = err
	}
	return count, err
}

// unsentRequestError tells a header that net/http refuses from a failed connection.
func unsentRequestError(request *http.Request, err error) error {
	for name, values := range request.Header {
		for _, value := range values {
			if !c1ValidHeaderToken(name) || strings.ContainsFunc(value, func(r rune) bool { return r < ' ' && r != '\t' || r == 0x7f }) {
				return sdkError(ErrorConfig, "HTTP headers are invalid")
			}
		}
	}
	return sendError(request, err)
}

func c1NoRedirectHTTPClient(client *http.Client) *http.Client {
	if client == nil {
		client = &http.Client{}
	}
	copy := *client
	copy.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	copy.Jar = nil
	return &copy
}

func c1OriginRoot(endpoint *url.URL) string {
	if endpoint == nil {
		return ""
	}
	return (&url.URL{Scheme: endpoint.Scheme, Host: endpoint.Host, Path: "/"}).String()
}

func removeQueryKeyFold(rawQuery, key string) string {
	if rawQuery == "" {
		return ""
	}
	parts := strings.Split(rawQuery, "&")
	kept := make([]string, 0, len(parts))
	for _, part := range parts {
		name := part
		if separator := strings.IndexByte(part, '='); separator >= 0 {
			name = part[:separator]
		}
		decoded, err := url.QueryUnescape(name)
		if err == nil {
			name = decoded
		}
		if strings.EqualFold(name, key) {
			continue
		}
		if part != "" {
			kept = append(kept, part)
		}
	}
	return strings.Join(kept, "&")
}

func addQueryKey(rawQuery, key, value string) string {
	query := rawQuery
	if query != "" {
		query += "&"
	}
	return query + url.QueryEscape(key) + "=" + url.QueryEscape(value)
}

func deleteHeaderFold(headers http.Header, name string) {
	for candidate := range headers {
		if strings.EqualFold(candidate, name) {
			delete(headers, candidate)
		}
	}
}

func c1ValidHeaderToken(value string) bool {
	if value == "" {
		return false
	}
	for _, character := range value {
		if character >= 'a' && character <= 'z' || character >= 'A' && character <= 'Z' || character >= '0' && character <= '9' {
			continue
		}
		switch character {
		case '!', '#', '$', '%', '&', '\'', '*', '+', '-', '.', '^', '_', '`', '|', '~':
		default:
			return false
		}
	}
	return true
}

func c1ValidHeaderValue(value string) bool {
	if !utf8.ValidString(value) {
		return false
	}
	for _, character := range value {
		if character == '\t' || character >= 0x20 && character != 0x7f {
			continue
		}
		return false
	}
	return true
}

func c1HeadersValid(headers http.Header) bool {
	for name, values := range headers {
		if !c1ValidHeaderToken(name) {
			return false
		}
		for _, value := range values {
			if !c1ValidHeaderValue(value) {
				return false
			}
		}
	}
	return true
}
