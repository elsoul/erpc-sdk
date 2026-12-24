package erpc

// How a WebSocket connection opens.

import (
	"context"
	"net"
	"net/http"
	"net/url"

	"github.com/gorilla/websocket"
)

// ensureConnection connects if there is no connection. It ends at once with ctx, and when the
// program closes the client.
func (t *webSocketTransport) ensureConnection(ctx context.Context) error {
	if t.unavailableNamespace != "" {
		return notConfiguredError(t.unavailableNamespace)
	}
	t.mu.Lock()
	connected := t.conn != nil
	t.mu.Unlock()
	if connected {
		return nil
	}
	limited, cancel := context.WithTimeout(ctx, t.timeout)
	defer cancel()
	dialContext, end := context.WithCancelCause(limited)
	defer end(nil)
	t.mu.Lock()
	t.connecting[&end] = true
	t.mu.Unlock()
	conn, response, err := dialWebSocket(dialContext, t.connectionURL.get(), t.login.get())
	t.mu.Lock()
	delete(t.connecting, &end)
	ended := dialContext.Err() != nil
	isUsed := err == nil && !ended && t.conn == nil
	if isUsed {
		t.conn = conn
		go t.readLoop(conn)
	}
	t.mu.Unlock()
	if err == nil && !isUsed {
		_ = conn.Close() // Its call has ended, or another call has connected.
	}
	if err != nil || ended {
		return connectError(dialContext, response, err, !t.direct)
	}
	return nil
}

// dialWebSocket connects. Once there is a TCP connection, the library looks only at the
// deadline of ctx, so the end of ctx closes that connection.
func dialWebSocket(ctx context.Context, endpoint *url.URL, headers http.Header) (*websocket.Conn, *http.Response, error) {
	endpoint = cloneURL(endpoint)
	endpoint.User = nil // The library refuses a URL with a user name.
	dialer := *websocket.DefaultDialer
	connect := dialer.NetDialContext
	switch {
	case endpoint.Scheme == "wss" && dialer.NetDialTLSContext != nil: // The program does the TLS itself.
		connect = dialer.NetDialTLSContext
	case connect != nil:
	case dialer.NetDial != nil:
		connect = func(_ context.Context, network, address string) (net.Conn, error) {
			return dialer.NetDial(network, address)
		}
	default:
		connect = new(net.Dialer).DialContext
	}
	stop := func() bool { return true }
	defer func() { stop() }()
	dialer.NetDialContext = func(dialContext context.Context, network, address string) (net.Conn, error) {
		connection, err := connect(dialContext, network, address)
		if err == nil {
			stop = context.AfterFunc(ctx, func() { _ = connection.Close() })
		}
		return connection, err
	}
	if dialer.NetDialTLSContext != nil {
		dialer.NetDialTLSContext = dialer.NetDialContext
	}
	return dialer.DialContext(ctx, endpoint.String(), headers)
}

// loginHeader returns what net/http sends to an endpoint with a user name: the Authorization
// of the program, or else the user name and the password.
func loginHeader(endpoint *url.URL, headers http.Header) http.Header {
	if endpoint.User == nil {
		return nil
	}
	if headers.Get("Authorization") != "" {
		return http.Header{"Authorization": headers["Authorization"]}
	}
	request := http.Request{Header: http.Header{}}
	password, _ := endpoint.User.Password()
	request.SetBasicAuth(endpoint.User.Username(), password)
	return request.Header
}
