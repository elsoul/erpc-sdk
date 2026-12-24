package erpc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type documentedMethodVector struct {
	WireOperation string `json:"wireOperation"`
	PublicNames   struct {
		Go string `json:"go"`
	} `json:"publicNames"`
	RequiredCount int               `json:"requiredCount"`
	Params        []json.RawMessage `json:"params"`
	Result        string            `json:"result"`
	ResultJSON    string            `json:"resultJson"`
}

type documentedClientVector struct {
	ClientContractID string   `json:"clientContractId"`
	Namespace        string   `json:"namespace"`
	BatchLimit       int      `json:"batchLimit"`
	WireOperations   []string `json:"wireOperations"`
}

type serviceMethodVector struct {
	WireOperation string `json:"wireOperation"`
	PublicNames   struct {
		Go string `json:"go"`
	} `json:"publicNames"`
	ParameterTypes []string          `json:"parameterTypes"`
	RequiredCount  int               `json:"requiredCount"`
	Arguments      []json.RawMessage `json:"arguments"`
	Params         json.RawMessage   `json:"params"`
	RequiredParams json.RawMessage   `json:"requiredParams"`
	Result         string            `json:"result"`
	ResultJSON     string            `json:"resultJson"`
}

type serviceVector struct {
	MethodSetID      string                `json:"methodSetId"`
	ClientContractID string                `json:"clientContractId"`
	BatchLimit       *int                  `json:"batchLimit"`
	WireOperations   []string              `json:"wireOperations"`
	Methods          []serviceMethodVector `json:"methods"`
}

type documentedVectorFile struct {
	Clients       []documentedClientVector `json:"clients"`
	Extras        []documentedClientVector `json:"extras"`
	Methods       []documentedMethodVector `json:"methods"`
	Services      []serviceVector          `json:"services"`
	NearSelectors map[string][]struct {
		Argument json.RawMessage            `json:"argument"`
		Params   map[string]json.RawMessage `json:"params"`
	} `json:"nearSelectors"`
	Surfaces []struct {
		ClientContractID string `json:"clientContractId"`
		Methods          []struct {
			PublicNames struct {
				Go string `json:"go"`
			} `json:"publicNames"`
		} `json:"methods"`
	} `json:"surfaces"`
}

var documentedVectors = func() documentedVectorFile {
	data, err := os.ReadFile("../../registry/fixtures/documented-rpc-vectors.json")
	if err != nil {
		panic(err)
	}
	var vectors documentedVectorFile
	if err := json.Unmarshal(data, &vectors); err != nil {
		panic(err)
	}
	return vectors
}()

func (vectors documentedVectorFile) client(clientContractID string) documentedClientVector {
	for _, client := range vectors.Clients {
		if client.ClientContractID == clientContractID {
			return client
		}
	}
	panic("no client vector for " + clientContractID)
}

func (vectors documentedVectorFile) method(wireOperation string) documentedMethodVector {
	for _, method := range vectors.Methods {
		if method.WireOperation == wireOperation {
			return method
		}
	}
	panic("no method vector for " + wireOperation)
}

func (vectors documentedVectorFile) service(methodSetID string) serviceVector {
	for _, service := range vectors.Services {
		if service.MethodSetID == methodSetID {
			return service
		}
	}
	panic("no service vector for " + methodSetID)
}

// publicNames lists every typed method of a client, in contract order.
func (vectors documentedVectorFile) publicNames(clientContractID string) []string {
	for _, surface := range vectors.Surfaces {
		if surface.ClientContractID == clientContractID {
			names := make([]string, len(surface.Methods))
			for i, method := range surface.Methods {
				names[i] = method.PublicNames.Go
			}
			return names
		}
	}
	panic("no surface vector for " + clientContractID)
}

// rpc returns the client's typed RPC value and its shared namespace.
func (vector documentedClientVector) rpc(client *Client) (reflect.Value, *RPCNamespace) {
	stem := strings.TrimSuffix(vector.Namespace, ".rpc")
	chain := reflect.ValueOf(client).Elem().FieldByNameFunc(func(name string) bool { return strings.EqualFold(name, stem) })
	rpc := chain.Elem().FieldByName("RPC")
	return rpc, rpc.Elem().FieldByName("RPCNamespace").Interface().(*RPCNamespace)
}

type documentedCall struct {
	ID     uint64          `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

// documentedTestClient answers every call with respond, batches in reverse order,
// and appends each request body to sent.
func documentedTestClient(t *testing.T, config Config, sent *[]string, respond func(documentedCall) string) *Client {
	t.Helper()
	config.HTTPClient = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		body, err := io.ReadAll(request.Body)
		if err != nil {
			return nil, err
		}
		*sent = append(*sent, string(body))
		reply := func(call documentedCall) string {
			return fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,%s}`, call.ID, respond(call))
		}
		var answer string
		var call documentedCall
		if json.Unmarshal(body, &call) == nil {
			answer = reply(call)
		} else {
			var calls []documentedCall
			if err := json.Unmarshal(body, &calls); err != nil {
				return nil, err
			}
			replies := make([]string, len(calls))
			for i, call := range calls {
				replies[len(calls)-1-i] = reply(call)
			}
			answer = "[" + strings.Join(replies, ",") + "]"
		}
		return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(answer))}, nil
	})}
	client, err := NewClient(config)
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func callDocumented(t *testing.T, rpc reflect.Value, name string, params []json.RawMessage) (any, error) {
	t.Helper()
	method := rpc.MethodByName(name)
	arguments := []reflect.Value{reflect.ValueOf(context.Background())}
	for i, param := range params {
		var kind reflect.Type
		if last := method.Type().NumIn() - 1; method.Type().IsVariadic() && i+1 >= last {
			kind = method.Type().In(last).Elem()
		} else {
			kind = method.Type().In(i + 1)
		}
		argument := reflect.New(kind)
		if err := json.Unmarshal(param, argument.Interface()); err != nil {
			t.Fatalf("%s argument %d: %v", name, i, err)
		}
		arguments = append(arguments, argument.Elem())
	}
	results := method.Call(arguments)
	err, _ := results[1].Interface().(error)
	return results[0].Interface(), err
}

func sameJSON(t *testing.T, left, right []byte) bool {
	t.Helper()
	var values [2]any
	for i, data := range [][]byte{left, right} {
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.UseNumber()
		if err := decoder.Decode(&values[i]); err != nil {
			t.Fatalf("decode %s: %v", data, err)
		}
	}
	return reflect.DeepEqual(values[0], values[1])
}

func requireErrorKind(t *testing.T, label string, err error, kind ErrorKind) {
	t.Helper()
	var sdkErr *Error
	if !errors.As(err, &sdkErr) || sdkErr.Kind != kind {
		t.Fatalf("%s error = %#v, want kind %s", label, err, kind)
	}
}

func TestDocumentedClientsSendExactlyTheDocumentedMethods(t *testing.T) {
	lists := map[string][]string{
		"arbitrum.rpc": ArbitrumRPCMethods, "arc.rpc": ArcRPCMethods, "base.rpc": BaseRPCMethods, "bsc.rpc": BscRPCMethods,
		"hyperliquid.rpc": HyperliquidRPCMethods, "kaia.rpc": KaiaRPCMethods, "monad.rpc": MonadRPCMethods,
		"optimism.rpc": OptimismRPCMethods, "polygon.rpc": PolygonRPCMethods, "robinhood.rpc": RobinhoodRPCMethods,
		"soneium.rpc": SoneiumRPCMethods, "tron.rpc": TronRPCMethods,
	}
	if len(documentedVectors.Clients) != len(lists) {
		t.Fatalf("documented clients = %d, want %d", len(documentedVectors.Clients), len(lists))
	}
	for _, vector := range documentedVectors.Clients {
		t.Run(vector.Namespace, func(t *testing.T) {
			var sent []string
			client := documentedTestClient(t, Config{APIKey: "key"}, &sent, func(call documentedCall) string {
				return `"result":` + documentedVectors.method(call.Method).ResultJSON
			})
			rpc, _ := vector.rpc(client)
			if !slices.Equal(lists[vector.Namespace], vector.WireOperations) {
				t.Fatalf("method list = %q", lists[vector.Namespace])
			}
			want := []string{"Batch", "BatchSettled", "Endpoint", "GoString", "Raw", "Request", "String"}
			for _, wireOperation := range vector.WireOperations {
				want = append(want, documentedVectors.method(wireOperation).PublicNames.Go)
			}
			slices.Sort(want)
			if got := goSurfaceInventory(rpc.Interface()); !slices.Equal(got, want) {
				t.Fatalf("surface = %q, want %q", got, want)
			}
			for _, wireOperation := range vector.WireOperations {
				method := documentedVectors.method(wireOperation)
				for _, params := range [][]json.RawMessage{method.Params, method.Params[:method.RequiredCount]} {
					sent = nil
					result, err := callDocumented(t, rpc, method.PublicNames.Go, params)
					if err != nil {
						t.Fatalf("%s: %v", wireOperation, err)
					}
					if got, err := json.Marshal(result); err != nil || !sameJSON(t, got, []byte(method.ResultJSON)) {
						t.Fatalf("%s result = %s, %v", wireOperation, got, err)
					}
					if len(sent) != 1 {
						t.Fatalf("%s sent %d requests", wireOperation, len(sent))
					}
					var call documentedCall
					if err := json.Unmarshal([]byte(sent[0]), &call); err != nil {
						t.Fatal(err)
					}
					wantParams, _ := json.Marshal(params)
					if call.Method != wireOperation || call.Params == nil || !sameJSON(t, call.Params, wantParams) {
						t.Fatalf("%s sent %s, want params %s", wireOperation, sent[0], wantParams)
					}
				}
			}
		})
	}
}

func TestEthereumAndAvalancheSendEachDocumentedMethodOnceToTheirChain(t *testing.T) {
	var sent, paths []string
	client := documentedTestClient(t, Config{APIKey: "documented-key"}, &sent, func(call documentedCall) string {
		return `"result":` + documentedVectors.method(call.Method).ResultJSON
	})
	defer client.Close()
	recordPaths(client.Avalanche.RPC.transport, &paths)
	recordPaths(client.Ethereum.RPC.transport, &paths)
	lists := map[string][]string{"avalanche.rpc": AvalancheExtraRPCMethods, "ethereum.rpc": EthereumExtraRPCMethods}
	chainPaths := map[string]string{"avalanche.rpc": "/ava/ext/bc/C/rpc", "ethereum.rpc": "/eth"}
	for _, vector := range documentedVectors.Extras {
		if !reflect.DeepEqual(lists[vector.Namespace], vector.WireOperations) {
			t.Fatalf("%s methods = %q", vector.Namespace, lists[vector.Namespace])
		}
		rpc, _ := vector.rpc(client)
		for _, wire := range append(slices.Clone(EthereumRPCMethods), vector.WireOperations...) {
			method := documentedVectors.method(wire)
			for _, params := range [][]json.RawMessage{method.Params, method.Params[:method.RequiredCount]} {
				sent, paths = nil, nil
				result, err := callDocumented(t, rpc, method.PublicNames.Go, params)
				if err != nil {
					t.Fatalf("%s %s: %v", vector.Namespace, wire, err)
				}
				encoded, _ := json.Marshal(result)
				if !sameJSON(t, encoded, []byte(method.ResultJSON)) {
					t.Errorf("%s = %s, want %s", wire, encoded, method.ResultJSON)
				}
				var call documentedCall
				if len(sent) != 1 || json.Unmarshal([]byte(sent[0]), &call) != nil || call.Method != wire {
					t.Fatalf("%s sent %q", wire, sent)
				}
				if want, _ := json.Marshal(params); !sameJSON(t, call.Params, want) {
					t.Errorf("%s params = %s, want %s", wire, call.Params, want)
				}
				if !reflect.DeepEqual(paths, []string{chainPaths[vector.Namespace]}) {
					t.Errorf("%s %s paths = %q", vector.Namespace, wire, paths)
				}
			}
		}
	}
}

func recordPaths(transport rpcTransport, paths *[]string) {
	client := *transport.(*httpRPCTransport).client
	next := client.Transport
	client.Transport = roundTripFunc(func(request *http.Request) (*http.Response, error) {
		*paths = append(*paths, request.URL.Path)
		return next.RoundTrip(request)
	})
	transport.(*httpRPCTransport).client = &client
}

func TestAvalancheSendsANativeRawCallToTheSharedPath(t *testing.T) {
	var sent, paths []string
	client := documentedTestClient(t, Config{APIKey: "documented-key"}, &sent, func(documentedCall) string { return `"result":"0x1"` })
	defer client.Close()
	recordPaths(client.Avalanche.RPC.transport, &paths)
	ctx := context.Background()
	if _, err := client.Avalanche.RPC.Batch(ctx, []BatchCall{{Method: "eth_chainId"}, {Method: "eth_accounts"}}); err != nil {
		t.Fatal(err)
	}
	if err := client.Avalanche.RPC.Raw(ctx, "platform.getHeight", map[string]any{}, new(any)); err != nil {
		t.Fatal(err)
	}
	if want := []string{"/ava/ext/bc/C/rpc", "/ava"}; !reflect.DeepEqual(paths, want) {
		t.Fatalf("paths = %q, want %q", paths, want)
	}
}

func TestDocumentedBatchKeepsCallOrderAndRefusesOneAboveTheLimit(t *testing.T) {
	for _, vector := range documentedVectors.Clients {
		t.Run(vector.Namespace, func(t *testing.T) {
			var sent []string
			client := documentedTestClient(t, Config{APIKey: "key"}, &sent, func(call documentedCall) string {
				return `"result":` + string(call.Params)
			})
			_, namespace := vector.rpc(client)
			calls := make([]BatchCall, vector.BatchLimit+1)
			for i := range calls {
				calls[i] = BatchCall{Method: "eth_chainId", Params: []int{i}}
			}
			if _, err := namespace.Batch(context.Background(), calls); len(sent) != 0 {
				t.Fatal("an oversized batch was sent")
			} else {
				requireErrorKind(t, "oversized batch", err, ErrorInvalidResponse)
			}
			results, err := namespace.Batch(context.Background(), calls[:vector.BatchLimit])
			if err != nil || len(results) != vector.BatchLimit || len(sent) != 1 {
				t.Fatalf("batch = %d results in %d requests, %v", len(results), len(sent), err)
			}
			for i, result := range results {
				if string(result) != fmt.Sprintf("[%d]", i) {
					t.Fatalf("result %d = %s", i, result)
				}
			}
			if results, err := namespace.Batch(context.Background(), nil); err != nil || results == nil || len(results) != 0 || len(sent) != 1 {
				t.Fatalf("empty batch = %#v, %v", results, err)
			}
		})
	}
}

func TestDocumentedParametersKeepTheirPositionWhenOneIsNil(t *testing.T) {
	var sent []string
	client := documentedTestClient(t, Config{APIKey: "key"}, &sent, func(documentedCall) string { return `"result":"0x"` })
	override := map[string]any{"0xabc": map[string]any{"balance": "0x1"}}
	if _, err := client.Polygon.RPC.EthCall(context.Background(), map[string]any{"to": "0xabc"}, nil, override); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Polygon.RPC.EthGetProof(context.Background(), "0xabc", nil, "latest"); err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{`[{"to":"0xabc"},null,{"0xabc":{"balance":"0x1"}}]`, `["0xabc",[],"latest"]`} {
		var call documentedCall
		if err := json.Unmarshal([]byte(sent[i]), &call); err != nil || string(call.Params) != want {
			t.Fatalf("params = %s, want %s", call.Params, want)
		}
	}
}

func TestDocumentedTypedResultsRejectWrongJSONTypesThatRawReturns(t *testing.T) {
	wrong := map[string][]string{
		"hex": {"1", "null"}, "nullable-hex": {"1"}, "string": {"1", "null"}, "boolean": {`"0x1"`, "null"},
		"address-list": {`"0x1"`, "null", "[null]"},
	}
	var result string
	var sent []string
	client := documentedTestClient(t, Config{APIKey: "key"}, &sent, func(documentedCall) string { return `"result":` + result })
	for _, vector := range documentedVectors.Clients {
		rpc, namespace := vector.rpc(client)
		for _, wireOperation := range vector.WireOperations {
			method := documentedVectors.method(wireOperation)
			for _, result = range wrong[method.Result] {
				label := vector.Namespace + " " + wireOperation + " " + result
				value, err := callDocumented(t, rpc, method.PublicNames.Go, method.Params)
				requireErrorKind(t, label, err, ErrorInvalidResponse)
				if !reflect.ValueOf(value).IsZero() {
					t.Fatalf("%s returned %#v with its error", label, value)
				}
				var raw json.RawMessage
				if err := namespace.Raw(context.Background(), wireOperation, nil, &raw); err != nil || string(raw) != result {
					t.Fatalf("%s raw = %s, %v", label, raw, err)
				}
			}
		}
	}
}

func TestDocumentedNullableHexReturnsNilForNull(t *testing.T) {
	var sent []string
	client := documentedTestClient(t, Config{APIKey: "key"}, &sent, func(documentedCall) string { return `"result":null` })
	if count, err := client.Polygon.RPC.EthGetBlockTransactionCountByHash(context.Background(), "0xabc"); err != nil || count != nil {
		t.Fatalf("count = %v, %v", count, err)
	}
}

func TestDocumentedClientsRedactSecretsFromRawBatchAndFormatting(t *testing.T) {
	var sent []string
	client := documentedTestClient(t, Config{PolygonRPC: &RPCEndpointConfig{
		HTTPURL: "https://node.example/path-secret?token=query-secret",
		Headers: http.Header{"Authorization": {"Bearer header-secret"}},
	}}, &sent, func(documentedCall) string {
		return `"error":{"code":-32000,"message":"path-secret query-secret header-secret","data":["path-secret","query-secret","header-secret"]}`
	})
	rpc := client.Polygon.RPC
	var raw json.RawMessage
	rawErr := rpc.Raw(context.Background(), "eth_chainId", nil, &raw)
	_, batchErr := rpc.Batch(context.Background(), []BatchCall{{Method: "eth_chainId"}})
	for label, err := range map[string]error{"raw": rawErr, "batch": batchErr} {
		requireErrorKind(t, label, err, ErrorRPC)
		if rendered := fmt.Sprintf("%v %s", err, err.(*Error).Data); strings.Contains(rendered, "secret") {
			t.Fatalf("%s error leaked a secret: %s", label, rendered)
		}
	}
	if rendered := fmt.Sprintf("%v %+v %#v %s", rpc, rpc, rpc, rpc.Endpoint()); strings.Contains(rendered, "secret") {
		t.Fatalf("formatting leaked a secret: %s", rendered)
	}
}

func TestZeroDocumentedClientReturnsAnErrorInsteadOfPanicking(t *testing.T) {
	rpc := &PolygonRPCClient{}
	_, typedErr := rpc.EthBlockNumber(context.Background())
	_, batchErr := rpc.Batch(context.Background(), nil)
	requireErrorKind(t, "typed", typedErr, ErrorConfig)
	requireErrorKind(t, "raw", rpc.Raw(context.Background(), "eth_chainId", nil, nil), ErrorConfig)
	requireErrorKind(t, "batch", batchErr, ErrorConfig)
	if rpc.Endpoint() != "" {
		t.Fatalf("endpoint = %q", rpc.Endpoint())
	}
}

func TestBaseSubscriptionsUseTheHostedRootOrTheDirectWebSocketURL(t *testing.T) {
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	targets := make(chan string, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		targets <- r.URL.String()
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		for {
			var request wireRequest
			if conn.ReadJSON(&request) != nil {
				return
			}
			_ = conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": "0x1"})
			_ = conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "method": "eth_subscription", "params": map[string]any{"subscription": "0x1", "result": map[string]any{"number": "0x2a"}}})
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	defaults, err := NewClient(Config{APIKey: "base-key"})
	if err != nil {
		t.Fatal(err)
	}
	if got := defaults.Base.Subscriptions.transport.connectionURL.get().String(); got != "wss://base.erpc.global/?api-key=base-key" {
		t.Fatalf("hosted Base WebSocket URL = %q", got)
	}
	for want, config := range map[string]Config{
		"/?api-key=base-key": {APIKey: "base-key", BaseEndpoint: server.URL},
		"/socket?token=a":    {BaseRPC: &RPCEndpointConfig{HTTPURL: "https://node.example", WebSocketURL: "ws" + strings.TrimPrefix(server.URL, "http") + "/socket?token=a"}},
	} {
		client, err := NewClient(config)
		if err != nil {
			t.Fatal(err)
		}
		subscription, err := client.Base.Subscriptions.Subscribe(ctx, "newHeads")
		if err != nil {
			t.Fatal(err)
		}
		if got := <-targets; got != want {
			t.Fatalf("target = %q, want %q", got, want)
		}
		var head struct{ Number string }
		if err := subscription.Next(ctx, &head); err != nil || head.Number != "0x2a" {
			t.Fatalf("head = %#v, %v", head, err)
		}
		if err := client.Close(); err != nil {
			t.Fatal(err)
		}
		requireErrorKind(t, "closed subscription", subscription.Next(ctx, &head), ErrorTransport)
	}

	httpOnly, err := NewClient(Config{BaseRPC: &RPCEndpointConfig{HTTPURL: "https://node.example"}})
	if err != nil {
		t.Fatal(err)
	}
	_, err = httpOnly.Base.Subscriptions.Subscribe(ctx, "newHeads")
	requireErrorKind(t, "missing WebSocket URL", err, ErrorNotConfigured)
	if namespace := err.(*Error).Namespace; namespace != "base.subscriptions" {
		t.Fatalf("namespace = %q", namespace)
	}
}

func TestBaseWebSocketPathStaysOutOfTheEndpointAndErrors(t *testing.T) {
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		var request wireRequest
		if conn.ReadJSON(&request) == nil {
			_ = conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32000, "message": "no path-secret"}})
		}
	}))
	defer server.Close()
	origin := "ws" + strings.TrimPrefix(server.URL, "http")
	client, err := NewClient(Config{BaseRPC: &RPCEndpointConfig{HTTPURL: "https://node.example", WebSocketURL: origin + "/path-secret"}})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	if got := client.Base.Subscriptions.Endpoint(); got != origin+"/" {
		t.Fatalf("endpoint = %q", got)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err = client.Base.Subscriptions.Subscribe(ctx, "newHeads")
	requireErrorKind(t, "refused subscription", err, ErrorRPC)
	if strings.Contains(err.Error(), "path-secret") {
		t.Fatalf("error leaked the path: %v", err)
	}
}
