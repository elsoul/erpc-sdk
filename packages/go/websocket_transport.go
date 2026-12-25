package erpc

// The WebSocket connection that requests and subscriptions of a chain share.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

func websocketURL(endpoint *url.URL, apiKey, path string) *url.URL {
	u := endpointPath(endpoint, path)
	if endpoint.Scheme == "https" {
		u.Scheme = "wss"
	} else {
		u.Scheme = "ws"
	}
	query := u.Query()
	query.Set("api-key", apiKey)
	u.RawQuery = query.Encode()
	return u
}

type wsResult struct {
	value json.RawMessage
	err   error
}

// wsPending is a request that waits for its answer.
type wsPending struct {
	reply  chan wsResult
	after  uint64            // the number of the last notification before the request
	starts *subscriptionFeed // if set, the answer is the ID of this subscription
	ends   *subscriptionFeed // if set, the answer true ends this subscription
	undo   string            // if set, the program gave up, and this method ends what the answer names
}

type webSocketTransport struct {
	connectionURL        hidden[*url.URL]
	login                hidden[http.Header] // for a connectionURL with a user name
	publicEndpoint       hidden[string]
	credential           hidden[string]
	timeout              time.Duration
	direct               bool
	unavailableNamespace string
	redactionVariants    hidden[[]string]
	nextID               atomic.Uint64

	mu       sync.Mutex
	writeMu  sync.Mutex
	conn     *websocket.Conn
	closed   *websocket.Conn // the connection that close ends
	pending  map[uint64]wsPending
	starting int // how many subscriptions wait for their ID
	// feeds holds the active subscriptions by ID. A Solana node can give equal subscriptions
	// of one connection the same ID, and then sends a notification once.
	feeds map[string]map[*subscriptionFeed]bool
	// abandoned holds the subscriptions that the node has and the program does not have: the
	// method that ends each one, by ID.
	abandoned map[string]string
	// early holds the last notifications that arrived while a subscription waited for its ID.
	early   []earlyNotification
	arrived uint64 // the number of the last one
	// connecting has the functions that end the calls that connect.
	connecting map[*context.CancelCauseFunc]bool
}

func newWebSocketTransport(connectionURL *url.URL, config resolvedConfig) *webSocketTransport {
	credential := connectionURL.Query().Get("api-key")
	transport := newConfiguredWebSocketTransport(connectionURL, config.timeout, credential, false, nil, "")
	transport.login = hide(loginHeader(connectionURL, config.headers))
	return transport
}

func newDirectWebSocketTransport(endpoint *resolvedRPCEndpointConfig, timeout time.Duration, namespace string) *webSocketTransport {
	if endpoint.webSocketURL == nil {
		return newUnavailableWebSocketTransport(timeout, namespace)
	}
	return newConfiguredWebSocketTransport(
		endpoint.webSocketURL, timeout, "", true, endpoint.redactionVariants, "",
	)
}

func newUnavailableWebSocketTransport(timeout time.Duration, namespace string) *webSocketTransport {
	endpoint := unavailableEndpoint(namespace)
	return newConfiguredWebSocketTransport(endpoint, timeout, "", false, nil, namespace)
}

func newConfiguredWebSocketTransport(
	connectionURL *url.URL,
	timeout time.Duration,
	credential string,
	direct bool,
	redactionVariants hidden[[]string],
	unavailableNamespace string,
) *webSocketTransport {
	return &webSocketTransport{
		connectionURL: hide(cloneURL(connectionURL)), publicEndpoint: hide(publicEndpointURL(connectionURL)), credential: hide(credential),
		timeout: timeout, direct: direct, unavailableNamespace: unavailableNamespace,
		redactionVariants: redactionVariants,
		connecting:        make(map[*context.CancelCauseFunc]bool),
		pending:           make(map[uint64]wsPending),
		feeds:             make(map[string]map[*subscriptionFeed]bool),
	}
}

// hidePath keeps the path of a caller's own WebSocket URL out of the endpoint,
// because it may hold a key.
func (t *webSocketTransport) hidePath(direct *resolvedRPCEndpointConfig) {
	if direct == nil || direct.webSocketURL == nil {
		return
	}
	t.publicEndpoint = hide(c1OriginRoot(direct.webSocketURL))
}

func (t *webSocketTransport) endpoint() string { return t.publicEndpoint.get() }

func (t *webSocketTransport) String() string {
	return fmt.Sprintf("WebSocketTransport{Endpoint:%q}", printedOrigin(t.publicEndpoint.get()))
}

func (t *webSocketTransport) GoString() string { return t.String() }

func (t *webSocketTransport) request(ctx context.Context, method string, params any, result any) error {
	return t.send(ctx, method, params, result, wsPending{})
}

// send decodes the answer to a request into result. A request that ends a subscription goes
// only to the connection of that subscription, because the next one uses the IDs again. If
// the subscription has ended, send sends nothing, and returns errSubscriptionEnded.
func (t *webSocketTransport) send(ctx context.Context, method string, params, result any, pending wsPending) error {
	if pending.ends == nil {
		if err := t.ensureConnection(ctx); err != nil {
			return err
		}
	}
	id := t.nextID.Add(1)
	pending.reply = make(chan wsResult, 1)
	t.mu.Lock()
	if pending.ends != nil && t.leave(pending.ends) {
		t.mu.Unlock()
		return errSubscriptionEnded
	}
	conn := t.conn
	if conn == nil { // It was lost just now, so no answer would come.
		t.mu.Unlock()
		return sdkError(ErrorTransport, "unable to send ERPC WebSocket request")
	}
	pending.after = t.arrived
	t.pending[id] = pending
	if pending.starts != nil {
		t.starting++
	}
	t.mu.Unlock()
	request := wireRequest{JSONRPC: "2.0", ID: id, Method: method, Params: params}
	t.writeMu.Lock()
	err := conn.WriteJSON(request)
	t.writeMu.Unlock()
	if err != nil {
		t.mu.Lock()
		t.forget(id)
		closing := t.closed == conn
		t.mu.Unlock()
		if closing && pending.ends != nil {
			return errSubscriptionEnded // close ends it in this moment.
		}
		return sdkError(ErrorTransport, "unable to send ERPC WebSocket request")
	}
	waitContext, cancel := context.WithTimeout(ctx, t.timeout)
	defer cancel()
	select {
	case response := <-pending.reply:
		if response.err != nil {
			return response.err
		}
		if err := json.Unmarshal(response.value, result); err != nil {
			return sdkError(ErrorInvalidResponse, "ERPC returned an unexpected result shape")
		}
		return nil
	case <-waitContext.Done():
		t.mu.Lock()
		// The answer to Unsubscribe still counts. The answer to a request to subscribe tells
		// what to end.
		if pending.ends == nil && t.forget(id).starts != nil {
			t.pending[id] = wsPending{reply: pending.reply, undo: pending.starts.unsubscribeMethod}
		}
		t.mu.Unlock()
		return waitContext.Err()
	}
}

// forget removes a request, and returns it. The caller holds t.mu.
func (t *webSocketTransport) forget(id uint64) wsPending {
	pending := t.pending[id]
	delete(t.pending, id)
	if pending.starts != nil {
		t.starting--
		t.endAbandoned()
	}
	return pending
}

func (t *webSocketTransport) readLoop(conn *websocket.Conn) {
	var cause error
	defer func() {
		if lost := t.connectionClosed(conn, cause); lost {
			_ = conn.Close()
		}
	}()
	for {
		_, message, err := conn.ReadMessage()
		if err != nil {
			cause = err
			return
		}
		var values []json.RawMessage
		if len(message) > 0 && message[0] == '[' {
			if json.Unmarshal(message, &values) != nil {
				continue
			}
		} else {
			values = []json.RawMessage{message}
		}
		for _, value := range values {
			t.dispatch(conn, value)
		}
	}
}

func (t *webSocketTransport) dispatch(conn *websocket.Conn, value json.RawMessage) {
	var envelope struct {
		ID     *uint64         `json:"id"`
		Result json.RawMessage `json:"result"`
		Error  *rpcErrorObject `json:"error"`
		Params *struct {
			Subscription json.RawMessage `json:"subscription"`
			Result       json.RawMessage `json:"result"`
		} `json:"params"`
	}
	if json.Unmarshal(value, &envelope) != nil {
		return
	}
	if envelope.ID != nil {
		t.mu.Lock()
		pending := t.forget(*envelope.ID)
		switch {
		case envelope.Error != nil || envelope.Result == nil:
		case pending.starts != nil:
			t.register(string(envelope.Result), pending.starts, pending.after)
		case pending.undo != "":
			t.abandon(string(envelope.Result), pending.undo)
		case pending.ends != nil && string(envelope.Result) == "true":
			t.stop(pending.ends.key)
		}
		t.mu.Unlock()
		if pending.reply == nil {
			return
		}
		if envelope.Error != nil {
			pending.reply <- wsResult{err: t.rpcError(envelope.Error)}
		} else {
			pending.reply <- wsResult{value: envelope.Result}
		}
		return
	}
	if envelope.Params != nil {
		t.notify(conn, string(envelope.Params.Subscription), envelope.Params.Result)
	}
}

// secrets returns what must not appear in an error.
func (t *webSocketTransport) secrets() []string {
	if t.direct {
		return t.redactionVariants.get()
	}
	return hostedRedactionVariants(t.credential.get(), t.login.get(), t.connectionURL.get())
}

func (t *webSocketTransport) rpcError(value *rpcErrorObject) error {
	secrets := t.secrets()
	return &Error{
		Kind: ErrorRPC, Code: value.Code,
		Message: redactString(value.Message, secrets),
		Data:    redactJSONWithVariants(value.Data, secrets),
	}
}

// connectionClosed ends what uses a connection. cause is the error of the last read. It returns
// whether the connection was lost, and its socket is then still open. Otherwise close ends the
// socket, and it returns an error if another one does so too.
func (t *webSocketTransport) connectionClosed(conn *websocket.Conn, cause error) (lost bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.conn != conn {
		return false
	}
	t.conn = nil
	lost = t.closed != conn
	end := errSubscriptionEnded
	if lost {
		end = connectionError(end.Message, cause, t.secrets)
	} else {
		cause = nil // The server has only answered close.
	}
	for _, equal := range t.feeds {
		for feed := range equal {
			t.remove(feed, end)
		}
	}
	t.abandoned = nil
	for id, pending := range t.pending {
		pending.reply <- wsResult{err: connectionError(closedMessage, cause, t.secrets)}
		t.forget(id)
	}
	t.early = nil
	return lost
}

func (t *webSocketTransport) close() error {
	t.mu.Lock()
	for end := range t.connecting {
		(*end)(errConnectClosed)
	}
	conn := t.conn
	t.closed = conn
	t.mu.Unlock()
	if conn == nil {
		return nil
	}
	// A request that cannot be written holds writeMu until the socket is closed.
	err := conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(time.Second))
	closeErr := conn.Close()
	t.connectionClosed(conn, nil)
	if err != nil {
		return sdkError(ErrorTransport, "unable to close ERPC WebSocket")
	}
	return closeErr
}
