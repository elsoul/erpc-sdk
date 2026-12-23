package erpc

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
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

func TestAnHTTPRefusalGivesItsReasonAndTheTimeToWait(t *testing.T) {
	const key = "erpc-test-credential"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "3")
		w.WriteHeader(http.StatusTooManyRequests)
		fmt.Fprintf(w, `{"message":"\u26a0\ufe0f Unauthorized API KEY %s"}`, key)
	}))
	defer server.Close()
	client, err := NewClient(Config{
		APIKey: key, Endpoint: server.URL, NearEndpoint: server.URL, TronEndpoint: server.URL,
		SuiEndpoint: server.URL, UserEndpoint: server.URL,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	ctx := context.Background()
	for name, call := range map[string]func() error{
		"solana":  func() error { _, err := client.Solana.RPC.GetSlot(ctx); return err },
		"evm":     func() error { _, err := client.Ethereum.RPC.ChainID(ctx); return err },
		"bitcoin": func() error { _, err := client.Bitcoin.RPC.GetBlockCount(ctx); return err },
		"near":    func() error { _, err := client.Near.RPC.Status(ctx); return err },
		"tron":    func() error { _, err := client.Tron.Wallet.GetNowBlock(ctx); return err },
		"sui":     func() error { _, err := client.Sui.GRPC.GetServiceInfo(ctx); return err },
		"rest":    func() error { _, err := client.Usage.GetMonthlyAPIKeyUsage(ctx, ""); return err },
	} {
		failure := failureOf(t, call())
		if failure.Status != http.StatusTooManyRequests || failure.RetryAfter != 3*time.Second ||
			failure.Reason != "Unauthorized API KEY [REDACTED]" ||
			failure.Error() != "erpc: request failed: Unauthorized API KEY [REDACTED] (HTTP 429)" {
			t.Errorf("%s: error = %#v", name, failure)
		}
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
		failure := failureOf(t, httpError(context.Background(), recorder.Result(), nil))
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

func TestAConnectionThatIsCutInsideAnAnswerIsClosed(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", SuiGRPCWebContentType)
		w.Header().Set("Content-Length", "100")
		fmt.Fprint(w, "{")
	}))
	defer server.Close()
	client, err := NewClient(Config{APIKey: "key", Endpoint: server.URL, SuiEndpoint: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	_, bitcoin := client.Bitcoin.RPC.GetBlockCount(context.Background())
	_, sui := client.Sui.GRPC.GetServiceInfo(context.Background())
	for _, err := range []error{bitcoin, sui} {
		if failure := failureOf(t, err); failure.Kind != ErrorTransport || failure.Reason != "closed" {
			t.Errorf("error = %#v", failure)
		}
	}
}

func TestAFailedConnectionIsNamedWithoutTheTextOfItsCause(t *testing.T) {
	const secret = "path-secret"
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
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
	_ = listener.Close()
	if got := reason(endpoint, nil); got != "refused" {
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
