package erpc

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRESTBearer(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer token" {
			t.Errorf("authorization = %q", r.Header.Get("Authorization"))
		}
		switch r.URL.Path {
		case "/v3/erpc/token-balance":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"max_tokens":100,"next_refill_at":null,"plan":"pro","remaining_tokens":75}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	client, err := NewClient(Config{APIKey: "token", Endpoint: server.URL, AccountEndpoint: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	balance, err := client.Account.GetTokenBalance(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if balance.RemainingTokens != 75 {
		t.Fatalf("balance = %#v", balance)
	}
}

func TestDirectRPCHeadersStayScopedAwayFromLegacyREST(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/direct":
			if got := r.Header.Get("X-Direct"); got != "solana" {
				t.Errorf("direct header = %q", got)
			}
			if got := r.Header.Get("X-Global"); got != "" {
				t.Errorf("global header leaked to direct RPC = %q", got)
			}
			if got := r.URL.Query().Get("api-key"); got != "" {
				t.Errorf("direct api key = %q", got)
			}
			var request wireRequest
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
				t.Fatal(err)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0", "id": request.ID, "result": uint64(7),
			})
		case "/v3/erpc/token-balance":
			if got := r.Header.Get("X-Global"); got != "shared" {
				t.Errorf("REST global header = %q", got)
			}
			if got := r.Header.Get("X-Direct"); got != "" {
				t.Errorf("direct header leaked to REST = %q", got)
			}
			if got := r.Header.Get("Authorization"); got != "Bearer shared-key" {
				t.Errorf("REST authorization = %q", got)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"max_tokens": 10, "next_refill_at": nil, "plan": "pro", "remaining_tokens": 9,
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	client, err := NewClient(Config{
		APIKey:          "shared-key",
		Endpoint:        server.URL,
		AccountEndpoint: server.URL,
		Headers:         http.Header{"X-Global": {"shared"}},
		SolanaRPC: &RPCEndpointConfig{
			HTTPURL: server.URL + "/direct?token=direct",
			Headers: http.Header{"X-Direct": {"solana"}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	if slot, err := client.Solana.RPC.GetSlot(context.Background()); err != nil || slot != 7 {
		t.Fatalf("direct slot = %d, %v", slot, err)
	}
	balance, err := client.Account.GetTokenBalance(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if balance.RemainingTokens != 9 {
		t.Fatalf("REST balance = %#v", balance)
	}
}

func TestRESTReportsAnUnreachableServer(t *testing.T) {
	client, err := NewCloudClient(CloudConfig{AccessToken: "token", Endpoint: noListener})
	if err != nil {
		t.Fatal(err)
	}
	var sdkErr *Error
	if _, err := client.Catalog.List(context.Background()); !errors.As(err, &sdkErr) || sdkErr.Kind != ErrorTransport {
		t.Fatalf("error = %#v", err)
	}
}

func TestAnErrorNamesAnArgumentAsGoDoes(t *testing.T) {
	client, err := NewCloudClient(CloudConfig{AccessToken: "token", Endpoint: noListener})
	if err != nil {
		t.Fatal(err)
	}
	_, resource := client.Resources.Get(context.Background(), " ")
	_, status := client.Resources.GetStatus(context.Background(), "")
	_, usage := client.Usage.GetMonthlyAPIKeyUsage(context.Background(), "2026-13")
	for _, test := range []struct {
		err  error
		text string
	}{
		{resource, "resourceID must not be empty"}, {status, "resourceID must not be empty"}, {usage, "yearMonth must use YYYY-MM format"},
	} {
		if failure := failureOf(t, test.err); failure.Kind != ErrorConfig || failure.Message != test.text {
			t.Errorf("error = %s: %q", failure.Kind, failure.Message)
		}
	}
}

func TestCloudRejectsPlainHTTPOutsideLocalhost(t *testing.T) {
	_, err := NewCloudClient(CloudConfig{AccessToken: "token", Endpoint: "http://example.com"})
	if err == nil {
		t.Fatal("expected configuration error")
	}
}

func TestKeylessUnconfiguredRESTAndNativeNamespacesFailWithoutIO(t *testing.T) {
	var requests int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		t.Fatalf("unexpected request to %s", r.URL)
	}))
	defer server.Close()
	client, err := NewClient(Config{
		SolanaRPC:  &RPCEndpointConfig{HTTPURL: server.URL + "/solana"},
		HTTPClient: server.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	checks := []struct {
		name      string
		namespace string
		call      func() error
	}{
		{
			name: "ethereum rpc", namespace: "ethereum.rpc",
			call: func() error {
				_, err := client.Ethereum.RPC.ChainID(context.Background())
				return err
			},
		},
		{
			name: "avalanche native", namespace: "avalanche.xChain",
			call: func() error {
				var result json.RawMessage
				return client.Avalanche.XChain.Request(context.Background(), "getHeight", nil, &result)
			},
		},
		{
			name: "account", namespace: "account",
			call: func() error {
				_, err := client.Account.GetTokenBalance(context.Background())
				return err
			},
		},
	}
	for _, check := range checks {
		t.Run(check.name, func(t *testing.T) {
			err := check.call()
			var sdkErr *Error
			if !errors.As(err, &sdkErr) || sdkErr.Kind != ErrorNotConfigured {
				t.Fatalf("error = %#v", err)
			}
			if sdkErr.Namespace != check.namespace {
				t.Fatalf("namespace = %q, want %q", sdkErr.Namespace, check.namespace)
			}
		})
	}
	if requests != 0 {
		t.Fatalf("unexpected request count = %d", requests)
	}
}
