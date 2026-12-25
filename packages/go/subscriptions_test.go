package erpc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestWebSocketSubscriptionLifecycle(t *testing.T) {
	const key = "ws-key"
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/eth" {
			http.NotFound(w, r)
			return
		}
		if r.URL.Query().Get("api-key") != key {
			t.Errorf("api key = %q", r.URL.Query().Get("api-key"))
		}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		for {
			var request wireRequest
			if err := conn.ReadJSON(&request); err != nil {
				return
			}
			switch request.Method {
			case "eth_subscribe":
				_ = conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": "sub-1"})
				_ = conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "method": "eth_subscription", "params": map[string]any{"subscription": "sub-1", "result": map[string]any{"number": "0x2a"}}})
			case "eth_unsubscribe":
				_ = conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": true})
			}
		}
	}))
	defer server.Close()
	client, err := NewClient(Config{APIKey: key, Endpoint: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	if endpoint := client.Ethereum.Subscriptions.Endpoint(); endpoint == "" || strings.Contains(endpoint, key) {
		t.Fatalf("public endpoint = %q", endpoint)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	subscription, err := client.Ethereum.Subscriptions.Subscribe(ctx, "newHeads")
	if err != nil {
		t.Fatal(err)
	}
	var header struct {
		Number string `json:"number"`
	}
	if err := subscription.Next(ctx, &header); err != nil {
		t.Fatal(err)
	}
	if header.Number != "0x2a" {
		t.Fatalf("header = %#v", header)
	}
	if ok, err := subscription.Unsubscribe(ctx); err != nil || !ok {
		t.Fatalf("unsubscribe = %v, %v", ok, err)
	}
	if ok, err := subscription.Unsubscribe(ctx); err != nil || !ok {
		t.Fatalf("second unsubscribe = %v, %v", ok, err)
	}
	var id string
	if err := json.Unmarshal(subscription.ID, &id); err != nil || id != "sub-1" {
		t.Fatalf("subscription id = %q, %v", id, err)
	}
}

func TestAnAnswerToUnsubscribeCountsAlsoIfTheProgramDoesNotWaitForIt(t *testing.T) {
	for name, answer := range map[string]string{
		"true": `"result":true`, "false": `"result":false`, "an error": `"error":{"code":-32000,"message":"busy"}`,
	} {
		t.Run(name, func(t *testing.T) {
			node := newSubscriptionNode(t)
			client, ctx := node.client(t)
			subscription := slotSubscription(t, ctx, client)
			short, giveUp := context.WithCancel(ctx)
			returned := make(chan struct{})
			node.mu.Lock()
			node.answers = map[string]string{"slotUnsubscribe": answer}
			node.before = func(string) { giveUp(); <-returned }
			node.mu.Unlock()
			if ok, err := subscription.Unsubscribe(short); ok || err != context.Canceled {
				t.Errorf("Unsubscribe = %v, %v", ok, err)
			}
			close(returned)
			if name != "true" {
				node.send(1, "7")
				expectNotification(t, ctx, subscription, 7)
			} else if err := subscription.Next(ctx, new(any)); !errors.Is(err, io.EOF) {
				t.Errorf("Next = %v", err)
			}
			transport := client.Solana.Subscriptions.transport
			transport.mu.Lock()
			defer transport.mu.Unlock()
			if stay := len(transport.pending) + transport.starting; stay != 0 {
				t.Errorf("%d requests stay after their answers", stay)
			}
		})
	}
}

func TestAnEqualSubscriptionEndsAlsoIfTheProgramDoesNotWaitForTheAnswerToUnsubscribe(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	first := slotSubscription(t, ctx, client)
	ended, cancel := context.WithCancel(ctx)
	cancel()
	node.mu.Lock()
	node.before = func(method string) {
		if method == "slotSubscribe" { // The second one waits for its answer.
			if ok, err := first.Unsubscribe(ended); ok || err != context.Canceled {
				t.Errorf("Unsubscribe = %v, %v", ok, err)
			}
		}
	}
	node.mu.Unlock()
	second := slotSubscription(t, ctx, client)
	expectEnd(t, ctx, node, second)
	expectEnd(t, ctx, node, first)
	if !errors.Is(first.Next(ctx, new(any)), io.EOF) || errors.Is(second.Next(ctx, new(any)), io.EOF) {
		t.Error("only the first one has a normal end")
	}
}

func TestUnsubscribeSendsNothingToTheNextConnection(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	old := slotSubscription(t, ctx, client)
	node.drop()
	node.awaitDisconnect(client)
	// This is what Unsubscribe does if the connection ends just before it sends the request.
	expectNoRequest := func(connections int) {
		t.Helper()
		var ok bool
		err := client.Solana.Subscriptions.transport.send(ctx, "slotUnsubscribe", []any{1}, &ok, wsPending{ends: old.feed})
		if _, opened := node.received(); err != errSubscriptionEnded || opened != connections {
			t.Errorf("the answer = %v, %v, with %d connections", ok, err, opened)
		}
	}
	expectNoRequest(1)
	next := slotSubscription(t, ctx, client)
	if string(next.ID) != string(old.ID) {
		t.Fatalf("IDs = %s, %s", old.ID, next.ID)
	}
	expectNoRequest(2)
	node.send(1, "7")
	expectNotification(t, ctx, next, 7)
	if requests, _ := node.received(); !slices.Equal(requests, []string{"slotSubscribe []", "slotSubscribe []"}) {
		t.Errorf("requests = %q", requests)
	}
}

func TestASubscriptionGetsNothingFromTheConnectionBefore(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	transport := client.Solana.Subscriptions.transport
	old := slotSubscription(t, ctx, client)
	closed := transport.conn
	if err := client.Close(); err != nil {
		t.Fatal(err)
	}
	// A closed connection can still hold notifications that arrived before.
	late := func(string) {
		transport.dispatch(closed, json.RawMessage(`{"method":"slotNotification","params":{"subscription":1,"result":5}}`))
	}
	node.mu.Lock()
	node.before = late
	node.mu.Unlock()
	next := slotSubscription(t, ctx, client)
	late("")
	if string(next.ID) != string(old.ID) {
		t.Fatalf("IDs = %s, %s", old.ID, next.ID)
	}
	node.send(1, "7")
	expectNotification(t, ctx, next, 7)
}

func TestNotificationsOfAnUnreadSubscriptionStayBounded(t *testing.T) {
	notification := json.RawMessage(`{"method":"slotNotification","params":{"subscription":7,"result":1}}`)
	for name, forget := range map[string]func(*webSocketTransport){
		"only an unsubscribe waits": func(t *webSocketTransport) {
			t.forget(1)
			t.dispatch(nil, notification)
			t.pending[2] = wsPending{ends: &subscriptionFeed{}}
		},
		"no connection": func(t *webSocketTransport) { t.connectionClosed(t.conn, nil) },
	} {
		transport := &webSocketTransport{starting: 1, pending: map[uint64]wsPending{
			1: {starts: &subscriptionFeed{}, reply: make(chan wsResult, 1)},
		}}
		for range 2*earlyBuffer + 1 {
			transport.dispatch(nil, notification)
		}
		if held := transport.early; len(held) != earlyBuffer/2+1 || held[0].number != transport.arrived-earlyBuffer/2 {
			t.Errorf("held %d notifications from number %d", len(held), held[0].number)
		}
		forget(transport)
		held := len(transport.early)
		transport.dispatch(nil, notification)
		if held += len(transport.early); held != 0 {
			t.Errorf("%s: held %d notifications", name, held)
		}
	}
}

func TestDirectWebSocketUsesExplicitTargetWithoutAPIKey(t *testing.T) {
	const apiKey = "shared-secret"
	var requests atomic.Int32
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/customer/socket" {
			http.NotFound(w, r)
			return
		}
		if got := r.URL.Query().Get("token"); got != "ws/x" {
			t.Errorf("websocket token = %q", got)
		}
		if got := r.URL.Query().Get("api-key"); got != "" {
			t.Errorf("websocket api key = %q", got)
		}
		requests.Add(1)
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		for {
			var request wireRequest
			if err := conn.ReadJSON(&request); err != nil {
				return
			}
			switch request.Method {
			case "eth_subscribe":
				_ = conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": "direct-sub"})
				_ = conn.WriteJSON(map[string]any{
					"jsonrpc": "2.0", "method": "eth_subscription",
					"params": map[string]any{"subscription": "direct-sub", "result": map[string]any{"number": "0x2a"}},
				})
			case "eth_unsubscribe":
				_ = conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": true})
			}
		}
	}))
	defer server.Close()
	directWebSocketURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/customer/socket?token=ws%2Fx"
	client, err := NewClient(Config{
		APIKey: apiKey,
		EthereumRPC: &RPCEndpointConfig{
			HTTPURL:      server.URL + "/customer/rpc?token=http%2Fsecret",
			WebSocketURL: directWebSocketURL,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	if got, want := client.Ethereum.Subscriptions.Endpoint(), "ws"+strings.TrimPrefix(server.URL, "http")+"/customer/socket"; got != want {
		t.Fatalf("public websocket endpoint = %q, want %q", got, want)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	subscription, err := client.Ethereum.Subscriptions.Subscribe(ctx, "newHeads")
	if err != nil {
		t.Fatal(err)
	}
	var header struct {
		Number string `json:"number"`
	}
	if err := subscription.Next(ctx, &header); err != nil {
		t.Fatal(err)
	}
	if header.Number != "0x2a" {
		t.Fatalf("header = %#v", header)
	}
	if ok, err := subscription.Unsubscribe(ctx); err != nil || !ok {
		t.Fatalf("unsubscribe = %v, %v", ok, err)
	}
	if requests.Load() != 1 {
		t.Fatalf("websocket connections = %d", requests.Load())
	}
}

func TestDirectSubscriptionWithoutWebSocketURLFailsLocally(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		t.Fatalf("unexpected websocket request to %s", r.URL)
	}))
	defer server.Close()
	client, err := NewClient(Config{
		APIKey: "shared-secret",
		EthereumRPC: &RPCEndpointConfig{
			HTTPURL: server.URL + "/rpc",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	_, err = client.Ethereum.Subscriptions.Subscribe(context.Background(), "newHeads")
	var sdkErr *Error
	if !errors.As(err, &sdkErr) || sdkErr.Kind != ErrorNotConfigured || sdkErr.Namespace != "ethereum.subscriptions" {
		t.Fatalf("error = %#v", err)
	}
	if requests.Load() != 0 {
		t.Fatalf("unexpected requests = %d", requests.Load())
	}
}

func TestDirectSubscriptionErrorsRedactIndependentEndpointSecrets(t *testing.T) {
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		var request wireRequest
		if err := conn.ReadJSON(&request); err != nil {
			t.Error(err)
			return
		}
		_ = conn.WriteJSON(map[string]any{
			"jsonrpc": "2.0", "id": request.ID,
			"error": map[string]any{
				"code":    -32000,
				"message": "ws%2fx ws/x header-secret",
				"data":    map[string]any{"ws/x": "ws%2fx", "header-secret": "header-secret"},
			},
		})
	}))
	defer server.Close()
	directWebSocketURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/socket?token=ws%2Fx"
	client, err := NewClient(Config{EthereumRPC: &RPCEndpointConfig{
		HTTPURL:      server.URL + "/rpc?token=http%2Fsecret",
		WebSocketURL: directWebSocketURL,
		Headers:      http.Header{"Authorization": {"Bearer header-secret"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	var result json.RawMessage
	err = client.Ethereum.Subscriptions.Raw(context.Background(), "eth_subscribe", []any{"newHeads"}, &result)
	if err == nil {
		t.Fatal("expected WebSocket RPC error")
	}
	var sdkErr *Error
	if !errors.As(err, &sdkErr) || sdkErr.Kind != ErrorRPC {
		t.Fatalf("error = %#v", err)
	}
	rendered := fmt.Sprintf("%v %#v", err, sdkErr.Data)
	for _, secret := range []string{"ws%2fx", "ws%2Fx", "ws/x", "header-secret"} {
		if strings.Contains(rendered, secret) {
			t.Fatalf("WebSocket error contains %q: %s", secret, rendered)
		}
	}
}
