package erpc

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// subscriptionNode answers as a Solana node does. Equal subscriptions of a connection
// get the same ID, and one request to unsubscribe ends them all. Each connection has IDs
// of its own, from 1.
type subscriptionNode struct {
	*httptest.Server
	// before runs before the answer to a request. The caller holds mu.
	before func(method string)
	// answers replaces the answer to a method, for example with "result":false.
	answers map[string]string
	open    atomic.Int32 // how many connections are open

	mu          sync.Mutex
	connections []*websocket.Conn
	ids         map[string]int // by request, of the last connection
	active      map[int]bool   // of the last connection
	requests    []string
	held        map[string]chan func() // by method
}

func newSubscriptionNode(t *testing.T) *subscriptionNode {
	t.Helper()
	node := &subscriptionNode{before: func(string) {}, held: map[string]chan func(){}}
	node.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		node.open.Add(1)
		defer node.open.Add(-1)
		connection, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		ids, active := map[string]int{}, map[int]bool{}
		node.mu.Lock()
		node.connections = append(node.connections, connection)
		node.ids, node.active = ids, active
		node.mu.Unlock()
		for {
			var request struct {
				ID     uint64          `json:"id"`
				Method string          `json:"method"`
				Params json.RawMessage `json:"params"`
			}
			if connection.ReadJSON(&request) != nil {
				return
			}
			node.answer(connection, ids, active, request.ID, request.Method, string(request.Params))
		}
	}))
	t.Cleanup(node.Close)
	return node
}

func (n *subscriptionNode) answer(connection *websocket.Conn, ids map[string]int, active map[int]bool, id uint64, method, params string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	text := method + " " + params
	n.requests = append(n.requests, text)
	n.before(method)
	answer := `"result":true`
	if n.answers[method] != "" {
		answer = n.answers[method]
	} else if strings.HasSuffix(method, "Unsubscribe") {
		var ended []int
		if json.Unmarshal([]byte(params), &ended) != nil || len(ended) != 1 || !active[ended[0]] {
			answer = `"error":{"code":-32602,"message":"Invalid subscription id."}`
		} else {
			delete(active, ended[0])
		}
	} else {
		if ids[text] == 0 {
			ids[text] = len(ids) + 1
		}
		active[ids[text]] = true
		answer = fmt.Sprintf(`"result":%d`, ids[text])
	}
	send := func() {
		_ = connection.WriteMessage(websocket.TextMessage, fmt.Appendf(nil, `{"jsonrpc":"2.0","id":%d,%s}`, id, answer))
	}
	if held := n.held[method]; held != nil {
		delete(n.held, method)
		held <- func() {
			n.mu.Lock()
			defer n.mu.Unlock()
			send()
		}
		return
	}
	send()
}

// hold keeps the answer to the next request for a method back. When the node has the
// request, the channel gives the function that sends the answer.
func (n *subscriptionNode) hold(method string) <-chan func() {
	n.mu.Lock()
	defer n.mu.Unlock()
	held := make(chan func(), 1)
	n.held[method] = held
	return held
}

// notify sends notifications of an active subscription. The caller holds mu.
func (n *subscriptionNode) notify(id int, values ...string) {
	for _, value := range values {
		if n.active[id] {
			_ = n.connections[len(n.connections)-1].WriteMessage(websocket.TextMessage, fmt.Appendf(nil,
				`{"jsonrpc":"2.0","method":"notification","params":{"subscription":%d,"result":%s}}`, id, value))
		}
	}
}

func (n *subscriptionNode) send(id int, values ...string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.notify(id, values...)
}

// end ends a subscription, as the node does after the result of a signature.
func (n *subscriptionNode) end(id int) {
	n.mu.Lock()
	defer n.mu.Unlock()
	delete(n.active, id)
}

// drop ends the last connection without a closing message.
func (n *subscriptionNode) drop() {
	n.mu.Lock()
	defer n.mu.Unlock()
	_ = n.connections[len(n.connections)-1].Close()
}

// awaitConnections waits until this number of connections is open.
func (n *subscriptionNode) awaitConnections(t *testing.T, count int32) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); n.open.Load() != count; time.Sleep(time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("%d connections are open, want %d", n.open.Load(), count)
		}
	}
}

// awaitDisconnect waits until the client has seen the end of its connection.
func (n *subscriptionNode) awaitDisconnect(client *Client) {
	transport := client.Solana.Subscriptions.transport
	for connected := true; connected; {
		transport.mu.Lock()
		connected = transport.conn != nil
		transport.mu.Unlock()
	}
}

// awaitRequests waits until the client waits for this number of answers.
func (n *subscriptionNode) awaitRequests(client *Client, count int) {
	transport := client.Solana.Subscriptions.transport
	for waiting := 0; waiting < count; {
		transport.mu.Lock()
		waiting = len(transport.pending)
		transport.mu.Unlock()
	}
}

// received returns the requests, and how many connections there were.
func (n *subscriptionNode) received() ([]string, int) {
	n.mu.Lock()
	defer n.mu.Unlock()
	return slices.Clone(n.requests), len(n.connections)
}

func (n *subscriptionNode) client(t *testing.T) (*Client, context.Context) {
	t.Helper()
	client, err := NewClient(Config{APIKey: "key", Endpoint: n.URL})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	return client, ctx
}
