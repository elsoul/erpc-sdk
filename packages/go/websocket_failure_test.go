package erpc

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

const (
	cannotConnect = "erpc: unable to connect to ERPC WebSocket"
	timedOut      = ": the connection timed out"
)

// noAnswer names the cases that wait for the end of the time limit. The other ones have
// the time limit that a client has without a setting, for a busy machine.
const noAnswer = "no answer in time"

func timeLimitOf(name string) time.Duration {
	if name == noAnswer {
		return 200 * time.Millisecond
	}
	return 0
}

// connectFailure returns the error of a subscription that cannot connect, though the
// program does not cancel it. The error matches context.DeadlineExceeded if its text says that
// the time is up.
func connectFailure(t *testing.T, ctx context.Context, config Config) *Error {
	t.Helper()
	client, err := NewClient(config)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	_, err = client.Solana.Subscriptions.SlotSubscribe(ctx)
	failure := failureOf(t, err)
	if failure.Kind != ErrorTransport || failure.Code != 0 || failure.RetryAfter != 0 ||
		errors.Is(failure, context.Canceled) || errors.Is(failure, context.DeadlineExceeded) != strings.HasSuffix(err.Error(), timedOut) {
		t.Errorf("error = %#v", failure)
	}
	return failure
}

func TestAWebSocketThatIsRefusedGivesTheStatus(t *testing.T) {
	const secret = "path-secret"
	status := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(`{"error":"refused ` + r.URL.String() + `"}`))
	}))
	defer server.Close()
	hosted := Config{APIKey: failureTestKey, Endpoint: server.URL + "/" + secret}
	own := Config{SolanaRPC: &RPCEndpointConfig{
		HTTPURL: server.URL, WebSocketURL: "ws" + strings.TrimPrefix(server.URL, "http") + "/" + secret,
	}}
	for _, test := range []struct {
		name   string
		config Config
		status int
		text   string
	}{
		{"a wrong key", hosted, 401, "; check the RPC key (HTTP 401)"},
		{"another refusal", hosted, 403, " (HTTP 403)"},
		{"no WebSocket", hosted, 200, " (HTTP 200)"},
		{"the caller's own node", own, 401, " (HTTP 401)"},
	} {
		status = test.status
		failure := connectFailure(t, context.Background(), test.config)
		if failure.Error() != cannotConnect+test.text || failure.Status != test.status || failure.Reason != "" {
			t.Errorf("%s: error = %q, %#v", test.name, failure, failure)
		}
	}
}

// noDeadline is a connection that ends only when it is closed.
type noDeadline struct{ net.Conn }

func (noDeadline) SetDeadline(time.Time) error { return nil }

func TestAWebSocketWithoutAnAnswerGivesTheReason(t *testing.T) {
	// The first bytes of each connection decide how it ends.
	listen := func(answer string, stay bool) string {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = listener.Close() })
		go func() {
			for {
				connection, err := listener.Accept()
				if err != nil {
					return
				}
				if stay {
					t.Cleanup(func() { _ = connection.Close() })
					continue
				}
				_, _ = connection.Read(make([]byte, 4096))
				_, _ = connection.Write([]byte(answer))
				_ = connection.Close()
			}
		}()
		return "http://" + listener.Addr().String()
	}
	plain := httptest.NewServer(nil)
	defer plain.Close()
	untrusted := httptest.NewTLSServer(nil)
	defer untrusted.Close()

	for _, test := range []struct{ name, endpoint, reason, text string }{
		{"no listener", noListener, "refused", ": the connection was refused"},
		{"closed", listen("", false), "closed", ": the connection was closed before the answer was complete"},
		{"no TLS", strings.Replace(plain.URL, "http:", "https:", 1), "tls", ": the TLS connection failed"},
		{"a certificate that is not trusted", untrusted.URL, "tls", ": the TLS connection failed"},
		{"not HTTP", listen("SSH-2.0-"+failureTestKey+"\r\n", false), "", ""},
		{"another protocol", listen("HTTP/1.1 101 Switching Protocols\r\nUpgrade: other\r\nConnection: Upgrade\r\n\r\n", false), "", ""},
		{noAnswer, listen("", true), "", timedOut},
	} {
		failure := connectFailure(t, context.Background(), Config{APIKey: failureTestKey, Endpoint: test.endpoint, Timeout: timeLimitOf(test.name)})
		if failure.Error() != cannotConnect+test.text || failure.Reason != test.reason || failure.Status != 0 {
			t.Errorf("%s: error = %q, %#v", test.name, failure, failure)
		}
	}

	saved := *websocket.DefaultDialer
	defer func() { *websocket.DefaultDialer = saved }()
	silent := Config{APIKey: failureTestKey, Endpoint: listen("", true)}
	expectTimeout := func(name string, ctx context.Context, config Config) {
		t.Helper()
		if failure := connectFailure(t, ctx, config); failure.Error() != cannotConnect+timedOut || failure.Reason != "" {
			t.Errorf("%s: error = %q, %#v", name, failure, failure)
		}
	}
	limited, cancel := context.WithTimeout(context.Background(), timeLimitOf(noAnswer))
	defer cancel()
	expectTimeout("the deadline of the caller", limited, silent)
	websocket.DefaultDialer.HandshakeTimeout = timeLimitOf(noAnswer)
	expectTimeout("the time limit of the library", context.Background(), silent)
	unknown := Config{APIKey: failureTestKey, Endpoint: "http://erpc.test"}
	withResolver(t, func(ctx context.Context) error { <-ctx.Done(); return ctx.Err() }, func() {
		expectTimeout("the time limit of the library before the address is known", context.Background(), unknown)
	})
	websocket.DefaultDialer.HandshakeTimeout = 0
	// At the time limit, the client also closes the connection. Here that comes first.
	websocket.DefaultDialer.NetDialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		connection, err := new(net.Dialer).DialContext(ctx, network, address)
		return noDeadline{connection}, err
	}
	silent.Timeout = timeLimitOf(noAnswer)
	expectTimeout("closed at the time limit", context.Background(), silent)
}

// withResolver runs a function while lookup answers instead of the name server.
func withResolver(t *testing.T, lookup func(context.Context) error, run func()) {
	t.Helper()
	saved := net.DefaultResolver
	defer func() { net.DefaultResolver = saved }()
	net.DefaultResolver = &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return nil, lookup(ctx)
	}}
	run()
}

func TestAWebSocketToAnUnknownHostGivesTheReason(t *testing.T) {
	const notFound = ": the host name was not found"
	for _, test := range []struct {
		name, reason, text string
		lookup             func(context.Context) error
	}{
		{"unknown", "dns", notFound, func(context.Context) error { return net.UnknownNetworkError("none") }},
		{"a name server that does not answer", "dns", notFound, func(context.Context) error { return os.ErrDeadlineExceeded }},
		// The end of the time limit is not an answer about the name.
		{noAnswer, "", timedOut, func(ctx context.Context) error { <-ctx.Done(); return ctx.Err() }},
	} {
		withResolver(t, test.lookup, func() {
			failure := connectFailure(t, context.Background(), Config{APIKey: failureTestKey, Endpoint: "http://erpc.test", Timeout: timeLimitOf(test.name)})
			if failure.Error() != cannotConnect+test.text || failure.Reason != test.reason {
				t.Errorf("%s: error = %q, %#v", test.name, failure, failure)
			}
		})
	}
}

func TestASubscriptionThatTheNodeDoesNotAnswerMatchesDeadlineExceeded(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	slotSubscription(t, ctx, client)
	silent := make(chan struct{})
	defer close(silent)
	node.mu.Lock()
	node.before = func(string) { <-silent }
	node.mu.Unlock()
	limited, cancel := context.WithTimeout(ctx, timeLimitOf(noAnswer))
	defer cancel()
	if _, err := client.Solana.Subscriptions.RootSubscribe(limited); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("the deadline of the caller: error = %#v", err)
	}
	client.Solana.Subscriptions.transport.timeout = timeLimitOf(noAnswer)
	if _, err := client.Solana.Subscriptions.RootSubscribe(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("the time limit of the client: error = %#v", err)
	}
}

func TestCallsThatConnectAtTheSameTimeShareOneConnection(t *testing.T) {
	var both sync.WaitGroup
	both.Add(2)
	var connections atomic.Int32
	closed := make(chan struct{}, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		number := connections.Add(1)
		both.Done()
		both.Wait()
		connection, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		var request struct{ ID uint64 }
		for connection.ReadJSON(&request) == nil {
			_ = connection.WriteJSON(map[string]any{"id": request.ID, "result": number})
		}
		closed <- struct{}{}
	}))
	defer server.Close()
	client, err := NewClient(Config{APIKey: failureTestKey, Endpoint: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	answers := make(chan int32, 2)
	for range 2 {
		go func() {
			var number int32
			if err := client.Solana.Subscriptions.Raw(context.Background(), "getSlot", nil, &number); err != nil {
				t.Error(err)
			}
			answers <- number
		}()
	}
	if first, second := <-answers, <-answers; first != second {
		t.Errorf("the answers came from the connections %d and %d", first, second)
	}
	select {
	case <-closed:
	case <-time.After(10 * time.Second):
		t.Error("the other connection stays open")
	}
}

func TestTheSocketOfALostConnectionIsClosed(t *testing.T) {
	closed := make(chan error, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		connection, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			closed <- err
			return
		}
		socket := connection.NetConn().(*net.TCPConn)
		defer socket.Close()
		_ = socket.CloseWrite()
		_ = socket.SetReadDeadline(time.Now().Add(10 * time.Second))
		_, err = io.Copy(io.Discard, socket) // It ends without an error when the client closes.
		closed <- err
	}))
	defer server.Close()
	client, err := NewClient(Config{APIKey: failureTestKey, Endpoint: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	_, err = client.Solana.Subscriptions.SlotSubscribe(context.Background())
	if failure := failureOf(t, err); failure.Kind != ErrorTransport {
		t.Errorf("error = %#v", failure)
	}
	if err := <-closed; err != nil {
		t.Errorf("the socket stays open: %v", err)
	}
}

// slowEnd gives the node time to answer the closing message before a client ends its
// socket.
type slowEnd struct {
	net.Conn
	closing atomic.Bool
}

func (c *slowEnd) Close() error {
	if !c.closing.Swap(true) {
		time.Sleep(50 * time.Millisecond)
	}
	return c.Conn.Close()
}

func TestCloseSucceedsIfTheNodeEndsTheConnectionToo(t *testing.T) {
	saved := *websocket.DefaultDialer
	defer func() { *websocket.DefaultDialer = saved }()
	websocket.DefaultDialer.NetDial = func(network, address string) (net.Conn, error) {
		connection, err := net.Dial(network, address)
		return &slowEnd{Conn: connection}, err
	}
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	slotSubscription(t, ctx, client)
	if err := client.Close(); err != nil {
		t.Errorf("Close = %v", err)
	}
}

func TestCloseDoesNotWaitForARequestThatCannotBeWritten(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	subscription := slotSubscription(t, ctx, client)
	transport := client.Solana.Subscriptions.transport
	transport.writeMu.Lock() // as such a request does
	defer transport.writeMu.Unlock()
	closed := make(chan error, 1)
	go func() { closed <- client.Close() }()
	select {
	case err := <-closed:
		if err != nil {
			t.Errorf("Close = %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Close waits for the request")
	}
	expectEnd(t, ctx, node, subscription)
}

func TestUnsubscribeSucceedsWhileTheClientCloses(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	for range 300 {
		subscription := slotSubscription(t, ctx, client)
		ended := make(chan error, 1)
		go func() {
			ok, err := subscription.Unsubscribe(ctx)
			if err == nil && !ok {
				err = errors.New("the subscription goes on")
			}
			ended <- err
		}()
		if err := client.Close(); err != nil {
			t.Fatal(err)
		}
		if err := <-ended; err != nil {
			t.Fatal(err)
		}
	}
}
