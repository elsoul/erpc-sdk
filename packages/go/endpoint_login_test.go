package erpc

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/gorilla/websocket"
)

func TestTheLoginOfAnEndpointIsNotShown(t *testing.T) {
	const name, password = "alice", "p@ss/w0rd"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request wireRequest
		_ = json.NewDecoder(r.Body).Decode(&request)
		if gotName, gotPassword, _ := r.BasicAuth(); gotName != name || gotPassword != password {
			t.Errorf("the endpoint got %q and %q", gotName, gotPassword)
		}
		text := fmt.Sprintf("no %s, %s, %s, %s", r.Header.Get("Authorization"), name, password, url.QueryEscape(password))
		if request.Method == "getSlot" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -1, "message": text, "data": text},
			})
			return
		}
		w.WriteHeader(http.StatusForbidden)
		_ = json.NewEncoder(w).Encode(map[string]string{"message": text})
	}))
	defer server.Close()
	host := strings.TrimPrefix(server.URL, "http://")
	endpoint := (&url.URL{Scheme: "http", User: url.UserPassword(name, password), Host: host, Path: "/tenant"}).String()
	client, err := NewClient(Config{
		APIKey: "key", Endpoint: endpoint, AvalancheEndpoint: endpoint, AccountEndpoint: endpoint, UserEndpoint: endpoint,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	const want = "no Basic [REDACTED], [REDACTED], [REDACTED], [REDACTED]"
	_, err = client.Solana.RPC.GetSlot(context.Background())
	if failure := failureOf(t, err); failure.Message != want || string(failure.Data) != `"`+want+`"` {
		t.Errorf("JSON-RPC error = %q, %s", failure.Message, failure.Data)
	}
	_, err = client.Avalanche.RPC.ChainID(context.Background())
	if failure := failureOf(t, err); failure.Reason != want || failure.Message != "request failed: "+want {
		t.Errorf("HTTP error = %q, %q", failure.Reason, failure.Message)
	}

	if variants := loginVariants(&url.URL{Host: host}); variants != nil {
		t.Errorf("an endpoint without a login: %q", variants)
	}

	shown := map[string]string{}
	var visit func(path string, value reflect.Value)
	visit = func(path string, value reflect.Value) {
		if value.Kind() != reflect.Pointer || value.IsNil() || value.Elem().Kind() != reflect.Struct {
			return
		}
		if part, ok := value.Interface().(interface{ Endpoint() string }); ok {
			shown[path] = part.Endpoint()
		}
		for index := range value.Elem().NumField() {
			if field := value.Elem().Type().Field(index); field.IsExported() {
				visit(path+"."+field.Name, value.Elem().Field(index))
			}
		}
	}
	visit("client", reflect.ValueOf(client))
	for path, text := range shown {
		if parsed, err := url.Parse(text); err != nil || parsed.User != nil || strings.Contains(text, name) {
			t.Errorf("%s.Endpoint() = %q", path, text)
		}
	}
	for path, text := range map[string]string{
		"client.Solana.RPC": "http://" + host + "/tenant", "client.Solana.Subscriptions": "ws://" + host + "/tenant/",
		"client.Ethereum.Subscriptions": "ws://" + host + "/tenant/eth", "client.Avalanche.Subscriptions": "ws://" + host + "/tenant/ava-ws",
	} {
		if shown[path] != text {
			t.Errorf("%s.Endpoint() = %q, want %q", path, shown[path], text)
		}
	}
}

func TestTheLoginOfAnEndpointIsSent(t *testing.T) {
	var got []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = slices.Concat(r.Header.Values("Authorization"), r.Header.Values("X-Own"))
		if !websocket.IsWebSocketUpgrade(r) {
			w.WriteHeader(http.StatusTeapot)
			return
		}
		connection, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer connection.Close()
		var request wireRequest
		if connection.ReadJSON(&request) == nil {
			_ = connection.WriteJSON(map[string]any{"id": request.ID, "error": map[string]any{"code": -1, "message": fmt.Sprintf("no %q", got)}})
		}
	}))
	defer server.Close()
	host := strings.TrimPrefix(server.URL, "http://")
	basic := func(login string) []string {
		return []string{"Basic " + base64.StdEncoding.EncodeToString([]byte(login))}
	}
	// Over a WebSocket, a header of the program is sent only in place of the login.
	for name, test := range map[string]struct {
		login           *url.Userinfo
		headers         http.Header
		http, webSocket []string
	}{
		"name and password": {url.UserPassword("alice", "p@ss/w0rd"), nil, basic("alice:p@ss/w0rd"), basic("alice:p@ss/w0rd")},
		"only a name":       {url.User("alice"), nil, basic("alice:"), basic("alice:")},
		"own headers":       {url.UserPassword("alice", "p@ss/w0rd"), http.Header{"authorization": {"Bearer own-token"}, "X-Own": {"1"}}, []string{"Bearer own-token", "1"}, []string{"Bearer own-token"}},
		"an empty header":   {url.User("alice"), http.Header{"Authorization": {""}}, basic("alice:"), basic("alice:")},
		"no login":          {nil, http.Header{"Authorization": {"Bearer own-token"}}, []string{"Bearer own-token"}, nil},
	} {
		t.Run(name, func(t *testing.T) {
			endpoint := (&url.URL{Scheme: "http", User: test.login, Host: host}).String()
			client, err := NewClient(Config{APIKey: "key", Endpoint: endpoint, AvalancheEndpoint: endpoint, Headers: test.headers})
			if err != nil {
				t.Fatal(err)
			}
			defer client.Close()
			ctx := context.Background()
			got = nil
			_, _ = client.Solana.RPC.GetSlot(ctx)
			if !slices.Equal(got, test.http) {
				t.Errorf("HTTP: Authorization = %q, want %q", got, test.http)
			}
			for chain, subscribe := range map[string]func() error{
				"Solana":    func() error { _, err := client.Solana.Subscriptions.SlotSubscribe(ctx); return err },
				"Ethereum":  func() error { _, err := client.Ethereum.Subscriptions.Subscribe(ctx, "newHeads"); return err },
				"Avalanche": func() error { _, err := client.Avalanche.Subscriptions.Subscribe(ctx, "newHeads"); return err },
			} {
				got = nil
				failure := failureOf(t, subscribe())
				if !slices.Equal(got, test.webSocket) {
					t.Errorf("%s: Authorization = %q, want %q", chain, got, test.webSocket)
				}
				if failure.Kind != ErrorRPC || len(got) > 0 && !strings.Contains(failure.Message, "[REDACTED]") || strings.Contains(failure.Message, "own-token") {
					t.Errorf("%s: error = %v", chain, failure)
				}
			}
		})
	}
}
