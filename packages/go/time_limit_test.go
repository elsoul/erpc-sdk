package erpc

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// wrappingTransport adds words of its own to an error, as a transport that traces calls does.
type wrappingTransport struct{ http.RoundTripper }

func (transport wrappingTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	response, err := transport.RoundTripper.RoundTrip(request)
	if err != nil {
		return nil, fmt.Errorf("traced: %w", err)
	}
	return response, nil
}

// A transport that tries a second server may give the errors of both.
func TestATimeLimitIsFoundNextToAnotherError(t *testing.T) {
	first := &url.Error{Op: "Post", URL: "https://first.example", Err: io.EOF}
	if !isTimeout(errors.Join(first, context.DeadlineExceeded)) || isTimeout(errors.Join(first, io.EOF)) {
		t.Error("the time limit of the second server is not found, or one is found that did not end")
	}
}

// The caller's own HTTP client and net/http have limits that end a call before its context ends.
func TestEachTimeLimitOfAnHTTPCallMatchesDeadlineExceeded(t *testing.T) {
	const limit = 300 * time.Millisecond
	// startServer returns the URL of a server that sends the start of an answer and then nothing.
	startServer := func(start string) string {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.Copy(io.Discard, r.Body)
			if start != "" {
				w.Header().Set("Content-Type", SuiGRPCWebContentType)
				w.Header().Set("Content-Length", "100")
				_, _ = io.WriteString(w, start)
				w.(http.Flusher).Flush()
			}
			<-r.Context().Done()
		}))
		t.Cleanup(server.Close)
		return server.URL
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0") // It accepts a connection, but never reads.
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	noTLS, tlsLimit := "https://"+listener.Addr().String(), &http.Transport{TLSHandshakeTimeout: limit}
	for _, test := range []struct {
		name, endpoint string
		client         *http.Client
	}{
		{"no answer", startServer(""), &http.Client{Timeout: limit}},
		{"a part of an answer", startServer("{"), &http.Client{Timeout: limit}},
		{"no TLS connection", noTLS, &http.Client{Transport: tlsLimit}},
		{"no TLS connection, in words of the caller", noTLS, &http.Client{Transport: wrappingTransport{tlsLimit}}},
	} {
		var calls sync.WaitGroup
		for name, call := range callsWith(t, Config{
			HTTPClient: test.client, APIKey: failureTestKey, Endpoint: test.endpoint, NearEndpoint: test.endpoint,
			TronEndpoint: test.endpoint, SuiEndpoint: test.endpoint, UserEndpoint: test.endpoint,
		}) {
			calls.Go(func() {
				var failure *Error
				err := call()
				if !errors.Is(err, context.DeadlineExceeded) || !errors.As(err, &failure) || failure.Kind != ErrorTransport ||
					!strings.HasSuffix(failure.Error(), timedOut) || failure.Reason != "" {
					t.Errorf("%s: %s: error = %#v", test.name, name, err)
				}
			})
		}
		calls.Wait()
	}
}

func TestATimeLimitAfterARepeatIsATimeLimit(t *testing.T) {
	repeats := new(atomic.Int32)
	repeats.Store(1)
	request := httptest.NewRequestWithContext(context.WithValue(t.Context(), repeatsKey{}, repeats), http.MethodPost, "/", nil)
	if err := sendError(request, os.ErrDeadlineExceeded); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("error = %#v", err)
	}
	// "dns" would say that nothing was sent.
	if failure := failureOf(t, sendError(request, &net.DNSError{IsTimeout: true})); failure.Reason != "closed" {
		t.Errorf("error = %#v", failure)
	}
}
