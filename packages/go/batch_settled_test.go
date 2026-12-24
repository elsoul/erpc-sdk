package erpc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"
)

type settledFailure struct {
	Kind    string          `json:"kind"`
	Code    int             `json:"code"`
	Status  int             `json:"status"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
	Hidden  string          `json:"hidden"`
}

type settledCase struct {
	CaseID   string                       `json:"caseId"`
	APIKey   string                       `json:"apiKey"`
	Status   int                          `json:"status"`
	Body     json.RawMessage              `json:"body"`
	Response []map[string]json.RawMessage `json:"response"`
	Settled  []struct {
		Value json.RawMessage `json:"value"`
		Error *settledFailure `json:"error"`
	} `json:"settled"`
	Failure *settledFailure `json:"failure"`
}

type batchSender interface {
	Batch(context.Context, []BatchCall) ([]json.RawMessage, error)
	BatchSettled(context.Context, []BatchCall) ([]BatchResult, error)
}

func batchSenders(client *Client) map[string]batchSender {
	return map[string]batchSender{
		"solana": client.Solana.RPC, "solana das": client.Solana.DAS, "ethereum": client.Ethereum.RPC, "avalanche": client.Avalanche.RPC,
		"bitcoin": client.Bitcoin.RPC, "base": client.Base.RPC, "arbitrum": client.Arbitrum.RPC, "polygon": client.Polygon.RPC,
		"bsc": client.Bsc.RPC, "optimism": client.Optimism.RPC, "kaia": client.Kaia.RPC, "soneium": client.Soneium.RPC,
		"monad": client.Monad.RPC, "hyperliquid": client.Hyperliquid.RPC, "arc": client.Arc.RPC, "robinhood": client.Robinhood.RPC,
		"near": client.Near.RPC, "tron": client.Tron.RPC,
	}
}

// client answers each batch as the case says, and counts the requests.
func (vector settledCase) client(t *testing.T, requests *int) *Client {
	t.Helper()
	node := &RPCEndpointConfig{
		HTTPURL: "https://node.example.test/path-secret?token=query-secret",
		Headers: http.Header{"Authorization": {"Bearer header-secret"}},
	}
	config := Config{
		SolanaRPC: node, EthereumRPC: node, AvalancheCRPC: node, BitcoinRPC: node, BaseRPC: node, ArbitrumRPC: node,
		PolygonRPC: node, BscRPC: node, OptimismRPC: node, KaiaRPC: node, SoneiumRPC: node, MonadRPC: node,
		HyperliquidRPC: node, ArcRPC: node, RobinhoodRPC: node, NearRPC: node, TronRPC: node,
	}
	if vector.APIKey != "" {
		config = Config{APIKey: vector.APIKey, Endpoint: "https://node.example.test"}
	}
	config.HTTPClient = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		*requests++
		var sent []wireRequest
		if err := json.NewDecoder(request.Body).Decode(&sent); err != nil {
			return nil, err
		}
		body, status := []byte(vector.Body), max(vector.Status, http.StatusOK)
		if vector.Response != nil {
			answers := make([]map[string]any, len(vector.Response))
			for i, answer := range vector.Response {
				answers[i] = map[string]any{"jsonrpc": "2.0"}
				for name, value := range answer {
					answers[i][name] = value
				}
				var call int
				if json.Unmarshal(answer["call"], &call) == nil {
					answers[i]["id"] = sent[call].ID
				}
			}
			body, _ = json.Marshal(answers)
		}
		return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(body)))}, nil
	})}
	client, err := NewClient(config)
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func (want settledFailure) check(t *testing.T, label string, err error) {
	t.Helper()
	var got *Error
	if !errors.As(err, &got) {
		t.Errorf("%s: error = %v, want %+v", label, err, want)
		return
	}
	kinds := map[string]ErrorKind{"http": ErrorHTTP, "invalid-response": ErrorInvalidResponse, "json-rpc": ErrorRPC}
	if got.Kind != kinds[want.Kind] || got.Code != want.Code || got.Status != want.Status || want.Message != "" && got.Message != want.Message ||
		want.Data != nil && !sameJSON(t, got.Data, want.Data) {
		t.Errorf("%s: error = %+v with data %s, want %+v with data %s", label, *got, got.Data, want, want.Data)
	}
	printed := fmt.Sprintf("%v %#v %s", BatchResult{Err: err}, *got, got.Data)
	if strings.Contains(printed, "secret") || want.Hidden != "" && (strings.Contains(printed, want.Hidden) || !strings.Contains(printed, "[REDACTED]")) {
		t.Errorf("%s: the error shows a credential: %s", label, printed)
	}
}

func TestABatchKeepsTheResultOfEachCall(t *testing.T) {
	var fixture struct {
		Calls []BatchCall   `json:"calls"`
		Cases []settledCase `json:"cases"`
	}
	loadGoRegistryJSON(t, "fixtures/batch-settled-cases.json", &fixture)
	for _, vector := range fixture.Cases {
		var requests int
		client := vector.client(t, &requests)
		for chain, sender := range batchSenders(client) {
			label := vector.CaseID + ", " + chain
			// These read an error without a code as one with the code 0, also outside a batch.
			withoutCode := vector.CaseID == "an-error-that-is-not-one-fails-alone" && slices.Contains([]string{"solana", "solana das", "ethereum", "avalanche"}, chain)
			first := vector.Failure

			requests = 0
			results, err := sender.BatchSettled(context.Background(), fixture.Calls)
			if vector.Failure != nil {
				vector.Failure.check(t, label, err)
			} else if err != nil {
				t.Errorf("%s: BatchSettled failed: %v", label, err)
			}
			if len(results) != len(vector.Settled) {
				t.Fatalf("%s: BatchSettled returned %d results, want %d", label, len(results), len(vector.Settled))
			}
			for i, want := range vector.Settled {
				got, place := results[i], fmt.Sprintf("%s, call %d", label, i)
				if want.Error == nil {
					if got.Err != nil || !sameJSON(t, got.Value, want.Value) {
						t.Errorf("%s: %s, %v, want %s", place, got.Value, got.Err, want.Value)
					}
					continue
				}
				if withoutCode {
					want.Error = &settledFailure{Kind: "json-rpc", Message: "no code"}
				}
				want.Error.check(t, place, got.Err)
				if got.Value != nil {
					t.Errorf("%s: the error comes with the value %s", place, got.Value)
				}
				if first == nil {
					first = want.Error
				}
			}

			values, err := sender.Batch(context.Background(), fixture.Calls)
			if first != nil {
				first.check(t, label+", Batch", err)
			} else if err != nil || len(values) != len(results) {
				t.Fatalf("%s: Batch returned %d values, %v", label, len(values), err)
			}
			for i, value := range values {
				if !sameJSON(t, value, vector.Settled[i].Value) {
					t.Errorf("%s: Batch returned %s for call %d", label, value, i)
				}
			}
			if requests != 2 {
				t.Errorf("%s: %d requests for two batches", label, requests)
			}
		}
	}
}

func TestOnlyAnAnswerWithTheIDOfACallFailsAlone(t *testing.T) {
	const ten, thirty = `{"id":1,"result":10}`, `{"id":3,"result":30}`
	calls := []BatchCall{{Method: "a"}, {Method: "b"}, {Method: "c"}}
	for answer, want := range map[string]string{
		"[" + ten + `,{"id":2,"error":"text"},` + thirty + "]":                      "10 failed 30",
		"[" + ten + `,{"id":2,"error":{"code":"1","message":"m"}},` + thirty + "]":  "10 failed 30",
		"[" + ten + `,{"id":2,"result":20,"error":[]},` + thirty + "]":              "10 failed 30",
		`[{"id":1,"error":{"code":"1"}},{"id":2},{"id":3,"result":{"a":[1, 2.0]}}]`: `failed failed {"a":[1, 2.0]}`,
		"[]": "failed failed failed",
		"[" + ten + `,{"result":20},` + thirty + "]":          "",
		"[" + ten + `,{"id":"2","result":20},` + thirty + "]": "",
		"[" + ten + `,20,` + thirty + "]":                     "",
		"[" + ten + `,null,` + thirty + "]":                   "",
		" null ":                                              "",
	} {
		for chain := range batchSenders(batchAnswerClient(t, "")) {
			// A new client numbers its calls from 1.
			results, err := batchSenders(batchAnswerClient(t, answer))[chain].BatchSettled(context.Background(), calls)
			if want == "" {
				requireErrorKind(t, chain+", "+answer, err, ErrorInvalidResponse)
			} else if err != nil {
				t.Errorf("%s, %s: %v", chain, answer, err)
			}
			var got []string
			for _, result := range results {
				if result.Err != nil {
					requireErrorKind(t, chain+", "+answer, result.Err, ErrorInvalidResponse)
					result.Value = json.RawMessage("failed")
				}
				got = append(got, string(result.Value))
			}
			if strings.Join(got, " ") != want {
				t.Errorf("%s, %s: results = %q, want %q", chain, answer, got, want)
			}
		}
	}
	// Batch refuses a list with an unreadable answer, whatever the other answers say.
	client := batchAnswerClient(t, `[{"id":1,"error":{"code":1,"message":"m"}},{"id":2,"error":"text"}]`)
	_, err := client.Solana.RPC.Batch(context.Background(), calls[:2])
	requireErrorKind(t, "Batch", err, ErrorInvalidResponse)
}

func TestBatchSettledRefusesWhatBatchRefuses(t *testing.T) {
	var sent int
	send := func(*http.Request) (*http.Response, error) {
		sent++
		return nil, io.ErrUnexpectedEOF
	}
	client, err := NewClient(Config{APIKey: "key", HTTPClient: &http.Client{Transport: roundTripFunc(send)}})
	if err != nil {
		t.Fatal(err)
	}
	unconfigured, err := NewClient(Config{BitcoinRPC: &RPCEndpointConfig{HTTPURL: "https://node.example.test"}})
	if err != nil {
		t.Fatal(err)
	}
	ended, cancel := context.WithCancel(context.Background())
	cancel()
	one, many := []BatchCall{{Method: "a"}}, func(count int) []BatchCall { return make([]BatchCall, count) }
	for _, entry := range []struct {
		label  string
		ctx    context.Context
		sender batchSender
		calls  []BatchCall
		kind   ErrorKind
		sent   int
	}{
		{"257 calls on Solana", context.Background(), client.Solana.RPC, many(257), ErrorInvalidResponse, 0},
		{"101 calls on Bitcoin", context.Background(), client.Bitcoin.RPC, many(101), ErrorInvalidResponse, 0},
		{"an indexed and a standard method", context.Background(), client.Solana.RPC, []BatchCall{{Method: "getProgramAccounts"}, {Method: "getSlot"}}, ErrorBatchPolicy, 0},
		{"a namespace without batches", context.Background(), client.Solana.Leaders, one, ErrorBatchPolicy, 0},
		{"a native Avalanche method", context.Background(), client.Avalanche.XChain, one, ErrorBatchPolicy, 0},
		{"parameters without a JSON form", context.Background(), client.Near.RPC, []BatchCall{{Method: "a", Params: func() {}}}, ErrorConfig, 0},
		{"no key for Solana", context.Background(), unconfigured.Solana.RPC, one, ErrorNotConfigured, 0},
		{"no key for TRON", context.Background(), unconfigured.Tron.RPC, one, ErrorNotConfigured, 0},
		{"no key for a native Avalanche method", context.Background(), unconfigured.Avalanche.PChain, one, ErrorNotConfigured, 0},
		{"a zero value", context.Background(), &PolygonRPCClient{}, nil, ErrorConfig, 0},
		{"a lost connection on Ethereum", context.Background(), client.Ethereum.RPC, one, ErrorTransport, 2},
		{"a lost connection on Kaia", context.Background(), client.Kaia.RPC, one, ErrorTransport, 2},
		{"a context that has ended", ended, client.Kaia.RPC, one, "", 0},
	} {
		sent = 0
		_, batchErr := entry.sender.Batch(entry.ctx, entry.calls)
		results, err := entry.sender.BatchSettled(entry.ctx, entry.calls)
		if results != nil || err == nil || !reflect.DeepEqual(err, batchErr) || sent != entry.sent {
			t.Errorf("%s: BatchSettled = %v, %v, Batch = %v, %d requests", entry.label, results, err, batchErr, sent)
		}
		var failure *Error
		if errors.As(err, &failure) != (entry.kind != "") || failure != nil && failure.Kind != entry.kind {
			t.Errorf("%s: error = %#v, want kind %q", entry.label, err, entry.kind)
		}
	}
	sent = 0
	for label, sender := range map[string]batchSender{"Solana": client.Solana.RPC, "Leaders": client.Solana.Leaders, "NEAR": client.Near.RPC, "Avalanche Info": client.Avalanche.Info} {
		values, batchErr := sender.Batch(context.Background(), nil)
		results, err := sender.BatchSettled(context.Background(), nil)
		if values == nil || results == nil || len(values)+len(results)+sent != 0 || batchErr != nil || err != nil {
			t.Errorf("%s: no calls = %#v, %v and %#v, %v, %d requests", label, values, batchErr, results, err, sent)
		}
	}
}
