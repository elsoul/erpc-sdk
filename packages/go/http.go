package erpc

// What the HTTP transports share: requests, redirects, headers, query keys, and
// reading an answer.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/url"
	"slices"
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

// noRedirectHTTPClient copies a client without its redirects and its cookie jar,
// which holds what the program keeps for other sites. A Cookie header that the
// caller configures is still sent.
func noRedirectHTTPClient(client *http.Client) *http.Client {
	client = withoutRedirects(client)
	client.Jar = nil
	return client
}

// cloneHeaders copies headers. The copy of nil is empty and can be written to. Of names that
// differ only in case, the copy has one: first one with a value, then the usual spelling, then
// the last of the sorted names.
func cloneHeaders(headers http.Header) http.Header {
	hasValue := func(name string) bool { return strings.Join(headers[name], "") != "" }
	names := make(map[string]string, len(headers))
	for _, name := range slices.Sorted(maps.Keys(headers)) {
		usual := http.CanonicalHeaderKey(name)
		other, exists := names[usual]
		if !exists || hasValue(name) && !hasValue(other) || hasValue(name) == hasValue(other) && other != usual {
			names[usual] = name
		}
	}
	result := make(http.Header, len(names))
	for usual, name := range names {
		values := slices.Clone(headers[name])
		switch usual {
		case "Authorization", "Content-Length", "Cookie", "Host", "Transfer-Encoding", "User-Agent":
			// net/http sends its own one beside another spelling. It does so with Accept-Encoding
			// too, but with the usual spelling it leaves the answer compressed.
			name = usual
		}
		if usual == "Cookie" && len(values) > 1 {
			// net/http adds the cookies of a jar to the first value, and drops the others.
			values = []string{strings.Join(values, "; ")}
		}
		result[name] = values
	}
	return result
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

var errBodyLimit = errors.New("response body limit")

// readBody reads a body of at most maximum bytes. It returns when the context
// ends, also while a read waits.
func readBody(ctx context.Context, response *http.Response, maximum int64) ([]byte, error) {
	var output bytes.Buffer
	done := make(chan error, 1)
	go func() { done <- fillBuffer(ctx, &output, response, maximum) }()
	var err error
	select {
	case <-ctx.Done():
		err = ctx.Err()
	case err = <-done:
	}
	if err != nil {
		_ = response.Body.Close() // Also ends a read that still waits.
		return nil, err
	}
	return output.Bytes(), nil
}

// fillBuffer reads into the free end of output until the body ends. It stops at
// the limit and with the context.
func fillBuffer(ctx context.Context, output *bytes.Buffer, response *http.Response, maximum int64) error {
	announced := int(min(response.ContentLength, maximum))
	for ctx.Err() == nil {
		if output.Available() == 0 {
			output.Grow(nextRoom(output.Len(), announced))
		}
		space := output.AvailableBuffer()
		space = space[:cap(space)]
		count, err := response.Body.Read(space)
		if count > 0 {
			if count > len(space) || int64(output.Len()) > maximum-int64(count) {
				return errBodyLimit
			}
			_, _ = output.Write(space[:count])
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
	return ctx.Err()
}

// nextRoom is how much a full buffer of this length grows for a body of the
// announced length.
func nextRoom(length, announced int) int {
	if length == 0 {
		announced = min(announced, 1<<20) // A server can announce more than it sends.
	}
	if rest := announced - length + 1; rest > 0 {
		return rest // With room for the read that finds the end.
	}
	// No length, or a wrong one: a small buffer gets four times its size, and a large one twice.
	return min(max(3*length, bytes.MinRead), 32<<10)
}

// unsentRequestError tells a header that net/http refuses from a failed connection.
func unsentRequestError(request *http.Request, err error) error {
	for name, values := range request.Header {
		for _, value := range values {
			if !c1ValidHeaderToken(name) || hasControlCharacter(value) {
				return sdkError(ErrorConfig, "HTTP headers are invalid")
			}
		}
	}
	return sendError(request, err)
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

// setHeader sets a header of the SDK in place of those of the caller, whose names can be
// written in another case.
func setHeader(headers http.Header, name, value string) {
	for candidate := range headers {
		if strings.EqualFold(candidate, name) {
			delete(headers, candidate)
		}
	}
	headers.Set(name, value)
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

// hasControlCharacter finds a control character other than a tab.
func hasControlCharacter(value string) bool {
	return strings.ContainsFunc(value, func(r rune) bool { return r < ' ' && r != '\t' || r == 0x7f })
}

func c1HeadersValid(headers http.Header) bool {
	for name, values := range headers {
		if !c1ValidHeaderToken(name) {
			return false
		}
		for _, value := range values {
			if !utf8.ValidString(value) || hasControlCharacter(value) {
				return false
			}
		}
	}
	return true
}
