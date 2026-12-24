package erpc

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// lateEnd ends a call in the last step of a WebSocket connection, which is to remove its
// deadline.
type lateEnd struct {
	net.Conn
	end func()
}

func (c lateEnd) SetDeadline(deadline time.Time) error {
	if deadline.IsZero() {
		c.end()
	}
	return c.Conn.SetDeadline(deadline)
}

// awaitEnd waits until the client closes a connection.
func awaitEnd(connection net.Conn) error {
	defer connection.Close()
	_ = connection.SetReadDeadline(time.Now().Add(10 * time.Second))
	_, err := io.Copy(io.Discard, connection)
	return err
}

// endWhileItConnects ends a call in each phase of its connection. The call fails at once,
// sends nothing, and leaves no connection. The client can connect again.
func endWhileItConnects(t *testing.T, text string, isCanceled bool, end func(cancel func(), client *Client)) {
	saved := *websocket.DefaultDialer
	defer func() { *websocket.DefaultDialer = saved }()
	limited, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var client *Client
	var stop func()
	call := func(name, endpoint string, sentByOthers uint64) {
		t.Helper()
		var err error
		if client, err = NewClient(Config{APIKey: failureTestKey, Endpoint: endpoint}); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = client.Close() })
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		stop = sync.OnceFunc(func() { end(cancel, client) })
		started := time.Now()
		_, err = client.Solana.Subscriptions.SlotSubscribe(ctx)
		if failure := failureOf(t, err); failure.Kind != ErrorTransport || failure.Error() != text || errors.Is(err, context.Canceled) != isCanceled {
			t.Errorf("%s: error = %#v, canceled: %v", name, failure, errors.Is(err, context.Canceled))
		}
		if waited := time.Since(started); waited > DefaultTimeout/2 {
			t.Errorf("%s: it waited %s", name, waited)
		}
		transport := client.Solana.Subscriptions.transport
		transport.mu.Lock()
		defer transport.mu.Unlock()
		if sent := transport.nextID.Load(); sent != sentByOthers || len(transport.connecting) != 0 {
			t.Errorf("%s: it sent %d requests, and %d calls connect", name, sent-sentByOthers, len(transport.connecting))
		}
	}

	const tls, ownTLS, proxied = "no answer to the TLS handshake", "no answer after the TLS of the program", "no answer of a proxy"
	for _, phase := range []struct{ name, request string }{
		{"no answer of the endpoint", "GET "}, {tls, "\x16\x03\x01"}, {ownTLS, "GET "}, {proxied, "CONNECT "},
	} {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		closed := make(chan error, 1)
		go func() {
			connection, err := listener.Accept()
			if err == nil {
				request := make([]byte, len(phase.request))
				_, _ = io.ReadFull(connection, request)
				stop()
				if err = awaitEnd(connection); string(request) != phase.request {
					err = fmt.Errorf("the request starts with %q", request)
				}
			}
			closed <- err
		}()
		endpoint := "http://" + listener.Addr().String()
		switch phase.name {
		case tls:
			endpoint = "https://" + listener.Addr().String()
		case ownTLS:
			websocket.DefaultDialer.NetDialTLSContext = func(context.Context, string, string) (net.Conn, error) {
				return net.Dial("tcp", listener.Addr().String())
			}
			endpoint = "https://erpc.test"
		case proxied:
			proxy, _ := url.Parse(endpoint)
			websocket.DefaultDialer.Proxy = http.ProxyURL(proxy)
			endpoint = "http://erpc.test"
		}
		call(phase.name, endpoint, 0)
		_ = listener.Close()
		if err := <-closed; err != nil {
			t.Errorf("%s: at the endpoint: %v", phase.name, err)
		}
	}
	websocket.DefaultDialer.Proxy = nil

	// The SDK uses what a program sets for the library.
	node := newSubscriptionNode(t)
	dial := func(network, address string) (net.Conn, error) {
		connection, err := net.Dial(network, address)
		return lateEnd{connection, stop}, err
	}
	websocket.DefaultDialer.NetDial = dial
	call("a connection of NetDial", node.URL, 0)
	slotSubscription(t, limited, client)
	node.awaitConnections(t, 1)
	_ = client.Close()
	websocket.DefaultDialer.NetDial = nil
	websocket.DefaultDialer.NetDialContext = func(_ context.Context, network, address string) (net.Conn, error) {
		return dial(network, address)
	}
	call("a connection of NetDialContext", node.URL, 0)
	node.awaitConnections(t, 0)

	// The next call has its connection before the program returns that of the first one.
	late, peer := net.Pipe()
	var next *Subscription
	websocket.DefaultDialer.NetDialContext = func(context.Context, string, string) (net.Conn, error) {
		websocket.DefaultDialer.NetDialContext = nil
		stop()
		next = slotSubscription(t, limited, client)
		return late, nil
	}
	call("a late connection", node.URL, 1)
	if err := awaitEnd(peer); err != nil {
		t.Errorf("a late connection stays open: %v", err)
	}
	node.send(1, "7")
	expectNotification(t, limited, next, 7)
	node.awaitConnections(t, 1)

	wait := func(ctx context.Context, _, _ string) (net.Conn, error) {
		stop()
		<-ctx.Done()
		return nil, ctx.Err()
	}
	websocket.DefaultDialer.NetDialContext = wait
	call("no TCP connection yet", "http://erpc.test", 0)
	websocket.DefaultDialer.NetDialContext = nil
	resolver := net.DefaultResolver
	defer func() { net.DefaultResolver = resolver }()
	net.DefaultResolver = &net.Resolver{PreferGo: true, Dial: wait}
	call("no answer about the host name", "http://erpc.test", 0)
}

func TestACanceledCallDoesNotWaitForTheConnection(t *testing.T) {
	endWhileItConnects(t, cannotConnect, true, func(cancel func(), _ *Client) { cancel() })
	endWhileItConnects(t, cannotConnect, true, func(cancel func(), client *Client) { cancel(); _ = client.Close() })
}

func TestCloseEndsTheCallsThatConnect(t *testing.T) {
	const closed = "erpc: ERPC WebSocket connection closed"
	endWhileItConnects(t, closed, false, func(_ func(), client *Client) { _ = client.Close() })
	endWhileItConnects(t, closed, false, func(cancel func(), client *Client) { _ = client.Close(); cancel() })

	// Two calls that start at the same time connect each for itself, and so does each chain.
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	endpoint := "http://" + listener.Addr().String()
	all, err := NewClient(Config{APIKey: failureTestKey, Endpoint: endpoint, BaseEndpoint: endpoint, AvalancheEndpoint: endpoint})
	if err != nil {
		t.Fatal(err)
	}
	solana := all.Solana.Subscriptions.Raw
	errs := make(chan error, 5)
	for _, raw := range []func(context.Context, string, any, any) error{
		solana, solana, all.Ethereum.Subscriptions.Raw, all.Base.Subscriptions.Raw, all.Avalanche.Subscriptions.Raw,
	} {
		go func() { errs <- raw(context.Background(), "test", nil, nil) }()
	}
	for range cap(errs) {
		connection, err := listener.Accept()
		if err != nil {
			t.Fatal(err)
		}
		defer connection.Close()
	}
	_ = all.Close()
	var failure *Error
	for range cap(errs) {
		if failure = failureOf(t, <-errs); failure.Error() != closed {
			t.Errorf("one of many calls: error = %#v", failure)
		}
	}

	// A program may cancel the call of another client with this error, as an errgroup does.
	other, err := NewClient(Config{APIKey: failureTestKey, Endpoint: endpoint})
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	canceled, cancel := context.WithCancelCause(context.Background())
	go func() { errs <- other.Solana.Subscriptions.Raw(canceled, "test", nil, nil) }()
	connection, err := listener.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	cancel(failure)
	if err := <-errs; err.Error() != cannotConnect || !errors.Is(err, context.Canceled) {
		t.Errorf("canceled with the error of a closed client: error = %#v", err)
	}

	// Close comes when the library has connected, and the call waits for the lock.
	saved := *websocket.DefaultDialer
	defer func() { *websocket.DefaultDialer = saved }()
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	transport := client.Solana.Subscriptions.transport
	websocket.DefaultDialer.NetDial = func(network, address string) (net.Conn, error) {
		connection, err := net.Dial(network, address)
		return lateEnd{connection, func() {
			transport.mu.Lock()
			time.AfterFunc(50*time.Millisecond, func() {
				for end := range transport.connecting { // as close does
					(*end)(errConnectClosed)
				}
				transport.mu.Unlock()
			})
		}}, err
	}
	_, err = client.Solana.Subscriptions.SlotSubscribe(ctx)
	if failure := failureOf(t, err); failure.Error() != closed {
		t.Errorf("connected just now: error = %#v", failure)
	}
	node.awaitConnections(t, 0)
}
