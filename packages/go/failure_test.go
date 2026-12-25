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
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func failureOf(t *testing.T, err error) *Error {
	t.Helper()
	var failure *Error
	if !errors.As(err, &failure) {
		t.Fatalf("error = %#v", err)
	}
	return failure
}

const failureTestKey = "erpc-test-credential"

// noListener is an endpoint where nothing listens. The port of a closed server is not one,
// because another test can get it.
const noListener = "http://127.0.0.1:1"

// callsOf returns one call for each transport.
func callsOf(t *testing.T, server *httptest.Server, timeout time.Duration) map[string]func() error {
	t.Helper()
	endpoint := server.URL
	return callsWith(t, Config{
		HTTPClient: server.Client(),
		APIKey:     failureTestKey, Endpoint: endpoint, NearEndpoint: endpoint, TronEndpoint: endpoint,
		SuiEndpoint: endpoint, UserEndpoint: endpoint, Timeout: timeout,
	})
}

func callsWith(t *testing.T, config Config) map[string]func() error {
	t.Helper()
	client, err := NewClient(config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	ctx := context.Background()
	return map[string]func() error{
		"solana":  func() error { _, err := client.Solana.RPC.GetSlot(ctx); return err },
		"evm":     func() error { _, err := client.Ethereum.RPC.ChainID(ctx); return err },
		"bitcoin": func() error { _, err := client.Bitcoin.RPC.GetBlockCount(ctx); return err },
		"near":    func() error { _, err := client.Near.RPC.Status(ctx); return err },
		"tron":    func() error { _, err := client.Tron.Wallet.GetNowBlock(ctx); return err },
		"sui":     func() error { _, err := client.Sui.GRPC.GetServiceInfo(ctx); return err },
		"rest":    func() error { _, err := client.Usage.GetMonthlyAPIKeyUsage(ctx, ""); return err },
	}
}

// callsOfOwnNode returns the same calls to a caller's own node.
func callsOfOwnNode(t *testing.T, node RPCEndpointConfig) map[string]func() error {
	t.Helper()
	calls := callsWith(t, Config{
		SolanaRPC: &node, EthereumRPC: &node, BitcoinRPC: &node, NearRPC: &node, TronHTTP: &node,
		SuiGRPCWeb: &SuiGRPCWebEndpointConfig{BaseURL: node.HTTPURL, Headers: node.Headers},
	})
	delete(calls, "rest") // it always asks ERPC
	return calls
}

func TestAnHTTPRefusalGivesItsReasonAndTheTimeToWait(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "3")
		w.WriteHeader(http.StatusTooManyRequests)
		fmt.Fprintf(w, `{"message":"\u26a0\ufe0f Unauthorized API KEY %s"}`, failureTestKey)
	}))
	defer server.Close()
	for name, call := range callsOf(t, server, 0) {
		failure := failureOf(t, call())
		if failure.Status != http.StatusTooManyRequests || failure.RetryAfter != 3*time.Second ||
			failure.Reason != "Unauthorized API KEY [REDACTED]" ||
			failure.Error() != "erpc: request failed: Unauthorized API KEY [REDACTED] (HTTP 429)" {
			t.Errorf("%s: error = %#v", name, failure)
		}
	}
}

func TestARefusalOfACallersOwnNodeHidesTheCredentialsOfItsURLAndHeaders(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		fmt.Fprint(w, `{"message":"refused path-secret, query-secret, header-secret and two=cookie-secret"}`)
	}))
	defer server.Close()
	for name, call := range callsOfOwnNode(t, RPCEndpointConfig{
		HTTPURL: server.URL + "/path-secret?key=query-secret",
		Headers: http.Header{"X-Node": {"header-secret"}, "Cookie": {"one=cookie-secret", "two=cookie-secret"}},
	}) {
		if failure := failureOf(t, call()); failure.Reason != "refused [REDACTED], [REDACTED], [REDACTED] and [REDACTED]" {
			t.Errorf("%s: error = %#v", name, failure)
		}
	}
}

func TestHTTP401SaysToCheckAnRPCKeyOfERPC(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		fmt.Fprint(w, `{"error":"Unauthorized."}`)
	}))
	defer server.Close()
	check := func(name string, err error, want string) {
		t.Helper()
		if failure := failureOf(t, err); failure.Error() != want || failure.Kind != ErrorHTTP || failure.Reason != "Unauthorized." {
			t.Errorf("%s: error = %q, %#v", name, failure, failure)
		}
	}
	const same = "erpc: request failed: Unauthorized. (HTTP 401)"
	for name, call := range callsOf(t, server, 0) {
		want := "erpc: request failed: Unauthorized; check the RPC key (HTTP 401)"
		if name == "rest" { // it takes an account key
			want = same
		}
		check(name, call(), want)
	}
	for name, call := range callsOfOwnNode(t, RPCEndpointConfig{HTTPURL: server.URL}) {
		check("own "+name, call(), same)
	}
}

func TestTheErrorForAMissingKeySaysWhereToCreateIt(t *testing.T) {
	const settings = "https://dashboard.erpc.global/en/user/settings"
	_, rpcError := NewClient(Config{APIKey: " "})
	_, cloudError := NewCloudClient(CloudConfig{AccessToken: " "})
	for want, err := range map[string]error{
		"APIKey must not be empty; create an RPC key at " + settings + "/rpc-keys, or set the endpoint of your own node, such as SolanaRPC": rpcError,
		"AccessToken must not be empty; create an API key at " + settings + "/api-keys":                                                     cloudError,
	} {
		if failure := failureOf(t, err); failure.Kind != ErrorConfig || failure.Message != want {
			t.Errorf("error = %s: %q", failure.Kind, failure.Message)
		}
	}
}

func TestACallThatSucceedsDoesNotListTheHiddenTexts(t *testing.T) {
	client := documentedTestClient(t, Config{APIKey: failureTestKey}, new([]string), func(documentedCall) string { return `"result":7` })
	list := func() []string {
		t.Error("the list was made without an error")
		return nil
	}
	client.Base.RPC.transport.(*documentedTransport).http.redactionVariants = list
	client.Bitcoin.RPC.transport.redactionVariants = list
	if err := client.Base.RPC.Request(context.Background(), "eth_chainId", []any{}, new(any)); err != nil {
		t.Error(err)
	}
	if _, err := client.Bitcoin.RPC.GetBlockCount(context.Background()); err != nil {
		t.Error(err)
	}
}

func TestTheReasonIsReadFromTheFormsTheEndpointsUse(t *testing.T) {
	for body, reason := range map[string]string{
		`{"error":"Unauthorized"}`:                                                     "Unauthorized",
		`{"error":{"code":-32000,"message":"Upstream\nfailed"}}`:                       "Upstream failed",
		`{"message":"` + strings.Repeat("x", 400) + `"}`:                               strings.Repeat("x", 300),
		`<html>Bad gateway</html>`:                                                     "",
		`{"error":{"code":1}}`:                                                         "",
		`{"message":"late","padding":"` + strings.Repeat("x", failureBodyLimit) + `"}`: "",
		`null`: "",
	} {
		recorder := httptest.NewRecorder()
		recorder.WriteHeader(http.StatusBadGateway)
		recorder.WriteString(body)
		failure := failureOf(t, httpError(context.Background(), recorder.Result(), nil, true))
		if failure.Reason != reason || failure.Status != http.StatusBadGateway || failure.RetryAfter != 0 {
			t.Errorf("%.40s: error = %#v", body, failure)
		}
	}
}

func TestTheTextOfARefusalThatNeverEndsIsNotAwaited(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer server.Close()
	client, err := NewClient(Config{APIKey: "key", Endpoint: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	_, err = client.Bitcoin.RPC.GetBlockCount(context.Background())
	if failure := failureOf(t, err); failure.Error() != "erpc: request failed (HTTP 503)" {
		t.Fatalf("error = %#v", failure)
	}
}

func TestAnAnswerThatDoesNotArriveInFullIsNotMalformed(t *testing.T) {
	for _, mode := range []string{"stalled", "cut", "reset in HTTP/2"} {
		server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.Copy(io.Discard, r.Body)
			w.Header().Set("Content-Type", SuiGRPCWebContentType)
			w.Header().Set("Content-Length", "100")
			fmt.Fprint(w, "{")
			w.(http.Flusher).Flush()
			if mode == "stalled" {
				<-r.Context().Done()
			}
			panic(http.ErrAbortHandler)
		}))
		if server.EnableHTTP2 = mode == "reset in HTTP/2"; server.EnableHTTP2 {
			server.StartTLS()
		} else {
			server.Start()
		}
		defer server.Close()
		for name, call := range callsOf(t, server, 500*time.Millisecond) {
			err := call()
			if mode == "stalled" {
				if !errors.Is(err, context.DeadlineExceeded) {
					t.Errorf("%s: %s: error = %#v", mode, name, err)
				}
			} else if failure := failureOf(t, err); failure.Kind != ErrorTransport || failure.Reason != "closed" {
				t.Errorf("%s: %s: error = %#v", mode, name, failure)
			}
		}
		response, err := server.Client().Get(server.URL)
		if err != nil {
			t.Fatal(err)
		}
		if mode != "stalled" {
			if _, err := localHTTPResponseBody(t.Context(), response, BridgeProviderTransport, 1000); bridgeCode(err) != BridgeProviderTransport {
				t.Errorf("%s: bridge: error = %#v", mode, err)
			}
		}
		_ = response.Body.Close()
	}
}

// An answer of 16 MiB and more was cut there, and the rest was not JSON.
func TestALargeAnswerArrives(t *testing.T) {
	large := strings.Repeat("a", 16<<20)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct{ ID json.RawMessage }
		_ = json.NewDecoder(r.Body).Decode(&request)
		fmt.Fprintf(w, `{"jsonrpc":"2.0","id":%s,"result":"%s"}`, request.ID, large)
	}))
	defer server.Close()
	node := &RPCEndpointConfig{HTTPURL: server.URL}
	client, err := NewClient(Config{SolanaRPC: node, PolygonRPC: node})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	for name, raw := range map[string]func(context.Context, string, any, any) error{
		"solana": client.Solana.RPC.Raw, "polygon": client.Polygon.RPC.Raw,
	} {
		var result string
		if err := raw(t.Context(), "aLargeAnswer", nil, &result); err != nil || result != large {
			t.Errorf("%s: %d bytes, error = %v", name, len(result), err)
		}
	}
}

// brokenHTTP2 resets every request, or closes its first connection without handling the
// request and answers the others with the status 404. With leave it accepts one connection.
func brokenHTTP2(t *testing.T, reset, leave bool) (*httptest.Server, *atomic.Int32) {
	const headers, endStream = 1, 1
	requests := new(atomic.Int32)
	server := httptest.NewUnstartedServer(nil)
	server.EnableHTTP2 = true
	server.Config.TLSNextProto = map[string]func(*http.Server, *tls.Conn, http.Handler){
		"h2": func(_ *http.Server, connection *tls.Conn, _ http.Handler) {
			_, _ = io.CopyN(io.Discard, connection, int64(len("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n")))
			_, _ = connection.Write([]byte{0, 0, 0, 4, 0, 0, 0, 0, 0}) // SETTINGS
			for {
				var frame [9]byte // length (3 bytes), type, flags, stream (4 bytes)
				if _, err := io.ReadFull(connection, frame[:]); err != nil {
					return
				}
				_, _ = io.CopyN(io.Discard, connection, int64(frame[0])<<16|int64(frame[1])<<8|int64(frame[2]))
				if frame[3] > headers || frame[4]&endStream == 0 {
					continue
				}
				if leave {
					_ = server.Listener.Close()
				}
				if stream := frame[5:]; requests.Add(1) == 1 && !reset { // GOAWAY: no stream was handled
					_, _ = connection.Write([]byte{0, 0, 8, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0})
				} else if reset { // RST_STREAM with PROTOCOL_ERROR
					_, _ = connection.Write(append(append([]byte{0, 0, 4, 3, 0}, stream...), 0, 0, 0, 1))
				} else { // HEADERS with END_STREAM, END_HEADERS and ":status: 404"
					_, _ = connection.Write(append(append([]byte{0, 0, 1, headers, 5}, stream...), 0x8d))
				}
			}
		},
	}
	server.StartTLS()
	t.Cleanup(server.Close)
	return server, requests
}

func TestARequestThatHTTP2DidNotHandleIsRepeatedAFewTimes(t *testing.T) {
	names := callsOf(t, httptest.NewUnstartedServer(nil), 0)
	delete(names, "rest") // a GET, which has no body
	for name := range names {
		server, requests := brokenHTTP2(t, false, false)
		if failure := failureOf(t, callsOf(t, server, 5*time.Second)[name]()); failure.Status != http.StatusNotFound || requests.Load() != 2 {
			t.Errorf("%s: closed: sent %d times: error = %#v", name, requests.Load(), failure)
		}
		server, requests = brokenHTTP2(t, true, false)
		if failure := failureOf(t, callsOf(t, server, 5*time.Second)[name]()); failure.Reason != "closed" || requests.Load() != 4 {
			t.Errorf("%s: reset: sent %d times: error = %#v", name, requests.Load(), failure)
		}
		// The repeat is refused, but the endpoint received the first request.
		server, requests = brokenHTTP2(t, true, true)
		if failure := failureOf(t, callsOf(t, server, 5*time.Second)[name]()); failure.Reason != "closed" || requests.Load() != 1 {
			t.Errorf("%s: reset, then refused: sent %d times: error = %#v", name, requests.Load(), failure)
		}
	}
}

func TestAFailedConnectionIsNamedWithoutTheTextOfItsCause(t *testing.T) {
	const secret = "path-secret"
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	plain := httptest.NewServer(http.NotFoundHandler())
	defer plain.Close()
	go func() {
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			_ = connection.Close()
		}
	}()
	endpoint := "http://" + listener.Addr().String() + "/" + secret
	reason := func(endpoint string, client *http.Client) string {
		t.Helper()
		sdk, err := NewClient(Config{EthereumRPC: &RPCEndpointConfig{HTTPURL: endpoint}, HTTPClient: client})
		if err != nil {
			t.Fatal(err)
		}
		defer sdk.Close()
		_, err = sdk.Ethereum.RPC.ChainID(context.Background())
		failure := failureOf(t, err)
		if failure.Kind != ErrorTransport || strings.Contains(failure.Error(), secret) {
			t.Fatalf("error = %#v", failure)
		}
		return failure.Reason
	}
	if got := reason(endpoint, nil); got != "closed" {
		t.Errorf("closed connection: reason = %q", got)
	}
	if got := reason(strings.Replace(plain.URL, "http:", "https:", 1)+"/"+secret, nil); got != "tls" {
		t.Errorf("plain server: reason = %q", got)
	}
	if got := reason(noListener+"/"+secret, nil); got != "refused" {
		t.Errorf("no listener: reason = %q", got)
	}
	for want, cause := range map[string]error{
		"dns": &net.DNSError{Err: "no such host", Name: secret},
		"tls": &net.OpError{Op: "remote error", Err: errors.New("tls: handshake failure")},
		// What net/http returns when the server closed the connection it kept open.
		"closed": errors.New("http: server closed idle connection"),
	} {
		client := &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
			return nil, cause
		})}
		if got := reason(endpoint, client); got != want {
			t.Errorf("%v: reason = %q", cause, got)
		}
	}
}
