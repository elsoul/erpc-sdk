package erpc

import (
	"bytes"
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

// serviceTarget returns the client that offers the methods of one service vector.
func serviceTarget(client *Client, methodSetID string) reflect.Value {
	return reflect.ValueOf(map[string]any{
		"bitcoin-extended":     client.Bitcoin.RPC,
		"near-extended":        client.Near.RPC,
		"tron-wallet":          client.Tron.Wallet,
		"tron-wallet-solidity": client.Tron.WalletSolidity,
	}[methodSetID])
}

type serviceRequest struct {
	url     string
	body    string
	headers http.Header
}

// serviceTestClient answers JSON-RPC calls with result in an envelope and TRON
// HTTP calls with result itself.
func serviceTestClient(t *testing.T, config Config, status int, result *string) (*Client, *[]serviceRequest) {
	t.Helper()
	sent := &[]serviceRequest{}
	config.HTTPClient = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		body, err := io.ReadAll(request.Body)
		if err != nil {
			return nil, err
		}
		*sent = append(*sent, serviceRequest{request.URL.String(), string(body), request.Header})
		var call struct {
			JSONRPC string `json:"jsonrpc"`
			ID      uint64 `json:"id"`
		}
		answer := *result
		if json.Unmarshal(body, &call) == nil && call.JSONRPC != "" {
			answer = fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":%s}`, call.ID, *result)
		}
		return &http.Response{StatusCode: status, Header: http.Header{"Location": {"https://elsewhere.example/"}}, Body: io.NopCloser(strings.NewReader(answer))}, nil
	})}
	client, err := NewClient(config)
	if err != nil {
		t.Fatal(err)
	}
	return client, sent
}

// nearTestArgument turns the vectors' neutral spelling into the Go type.
func nearTestArgument(t *testing.T, kind string, raw json.RawMessage) any {
	t.Helper()
	blockID := func(raw json.RawMessage) *NearBlockID {
		if raw == nil {
			return nil
		}
		id := &NearBlockID{}
		if err := json.Unmarshal(raw, &id.Height); err != nil {
			id.Height = nil
			if err := json.Unmarshal(raw, &id.Hash); err != nil {
				t.Fatal(err)
			}
		}
		return id
	}
	if kind == "near-block-id" {
		return *blockID(raw)
	}
	if kind == "near-wait-until" {
		var status NearWaitUntil
		if err := json.Unmarshal(raw, &status); err != nil {
			t.Fatal(err)
		}
		return status
	}
	if kind == "near-access-keys" {
		var keys []NearAccessKeyReference
		if err := json.Unmarshal(raw, &keys); err != nil {
			t.Fatal(err)
		}
		return keys
	}
	var fields struct {
		Finality                                                *NearFinality
		BlockID                                                 json.RawMessage
		ShardID                                                 *uint64
		ChunkID, EpochID, Hash, SenderAccountID, SignedTxBase64 *string
	}
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	switch kind {
	case "near-block":
		return NearBlockReference{Finality: fields.Finality, BlockID: blockID(fields.BlockID)}
	case "near-chunk":
		return NearChunkReference{ChunkID: fields.ChunkID, BlockID: blockID(fields.BlockID), ShardID: fields.ShardID}
	case "near-epoch":
		return NearEpochReference{EpochID: fields.EpochID, BlockID: blockID(fields.BlockID)}
	case "near-transaction":
		return NearTransactionReference{Hash: fields.Hash, SenderAccountID: fields.SenderAccountID, SignedTxBase64: fields.SignedTxBase64}
	}
	t.Fatalf("unknown NEAR parameter type %s", kind)
	return nil
}

func callService(t *testing.T, target reflect.Value, vector serviceMethodVector, count int) (any, error) {
	t.Helper()
	method := target.MethodByName(vector.PublicNames.Go)
	arguments := []reflect.Value{reflect.ValueOf(context.Background())}
	for i, raw := range vector.Arguments[:count] {
		if kind := vector.ParameterTypes[i]; strings.HasPrefix(kind, "near-") {
			arguments = append(arguments, reflect.ValueOf(nearTestArgument(t, kind, raw)))
			continue
		}
		var argument reflect.Value
		if i < vector.RequiredCount {
			argument = reflect.New(method.Type().In(i + 1))
		} else {
			argument = reflect.ValueOf(new(any))
		}
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if err := decoder.Decode(argument.Interface()); err != nil {
			t.Fatalf("%s argument %d: %v", vector.PublicNames.Go, i, err)
		}
		arguments = append(arguments, argument.Elem())
	}
	results := method.Call(arguments)
	err, _ := results[1].Interface().(error)
	return results[0].Interface(), err
}

func TestServiceClientsOfferExactlyTheDocumentedMethods(t *testing.T) {
	result := "{}"
	client, _ := serviceTestClient(t, Config{APIKey: "service-key"}, http.StatusOK, &result)
	for _, service := range documentedVectors.Services {
		want := []string{"Endpoint", "GoString", "String"}
		if service.BatchLimit != nil {
			want = append(want, "Batch", "Raw", "Request")
			want = append(want, documentedVectors.publicNames(service.ClientContractID)...)
		} else {
			for _, method := range service.Methods {
				want = append(want, method.PublicNames.Go)
			}
		}
		slices.Sort(want)
		if got := goSurfaceInventory(serviceTarget(client, service.MethodSetID).Interface()); !slices.Equal(got, want) {
			t.Errorf("%s surface = %q, want %q", service.MethodSetID, got, want)
		}
	}
}

func TestServiceMethodsSendTheirDocumentedParametersOnce(t *testing.T) {
	var result string
	client, sent := serviceTestClient(t, Config{APIKey: "service-key"}, http.StatusOK, &result)
	for _, service := range documentedVectors.Services {
		for _, method := range service.Methods {
			result = method.ResultJSON
			for count, params := range map[int]json.RawMessage{len(method.Arguments): method.Params, method.RequiredCount: method.RequiredParams} {
				label := fmt.Sprintf("%s.%s with %d arguments", service.MethodSetID, method.PublicNames.Go, count)
				*sent = nil
				value, err := callService(t, serviceTarget(client, service.MethodSetID), method, count)
				if err != nil {
					t.Fatalf("%s: %v", label, err)
				}
				if got, err := json.Marshal(value); err != nil || !sameJSON(t, got, []byte(method.ResultJSON)) {
					t.Fatalf("%s result = %s, %v", label, got, err)
				}
				if len(*sent) != 1 {
					t.Fatalf("%s sent %d requests", label, len(*sent))
				}
				request := (*sent)[0]
				if service.BatchLimit == nil {
					if request.url != "https://tron.erpc.global"+method.WireOperation+"?api-key=service-key" || !sameJSON(t, []byte(request.body), params) {
						t.Fatalf("%s sent %s to %s, want %s", label, request.body, request.url, params)
					}
					continue
				}
				var call documentedCall
				if err := json.Unmarshal([]byte(request.body), &call); err != nil {
					t.Fatal(err)
				}
				if call.Method != method.WireOperation || call.Params == nil || !sameJSON(t, call.Params, params) {
					t.Fatalf("%s sent %s, want params %s", label, request.body, params)
				}
			}
		}
	}
}

func TestServiceTypedResultsRejectWrongJSONTypes(t *testing.T) {
	var result string
	client, _ := serviceTestClient(t, Config{APIKey: "service-key"}, http.StatusOK, &result)
	for _, service := range documentedVectors.Services {
		for _, method := range service.Methods {
			if method.Result == "json" {
				continue
			}
			for _, result = range []string{`{"unexpected":1}`, "null", "-1"} {
				_, err := callService(t, serviceTarget(client, service.MethodSetID), method, len(method.Arguments))
				requireErrorKind(t, method.PublicNames.Go+" "+result, err, ErrorInvalidResponse)
			}
		}
	}
}

func serviceNamespaces(client *Client) map[string]*RPCNamespace {
	return map[string]*RPCNamespace{"bitcoin": client.Bitcoin.RPC.RPCNamespace, "near": client.Near.RPC.RPCNamespace}
}

func TestBitcoinAndNearBatchesKeepCallOrderAndRefuse101Calls(t *testing.T) {
	var sent []string
	client := documentedTestClient(t, Config{APIKey: "key"}, &sent, func(call documentedCall) string { return `"result":` + string(call.Params) })
	for chain, namespace := range serviceNamespaces(client) {
		sent = nil
		calls := make([]BatchCall, 101)
		for i := range calls {
			calls[i] = BatchCall{Method: "status", Params: []int{i}}
		}
		_, err := namespace.Batch(context.Background(), calls)
		requireErrorKind(t, chain, err, ErrorInvalidResponse)
		if len(sent) != 0 {
			t.Fatalf("%s sent an oversized batch", chain)
		}
		results, err := namespace.Batch(context.Background(), calls[:100])
		if err != nil || len(results) != 100 || len(sent) != 1 {
			t.Fatalf("%s batch = %d results in %d requests, %v", chain, len(results), len(sent), err)
		}
		for i, result := range results {
			if string(result) != fmt.Sprintf("[%d]", i) {
				t.Fatalf("%s result %d = %s", chain, i, result)
			}
		}
	}
}

// batchAnswerClient answers every request with the same bytes.
func batchAnswerClient(t *testing.T, answer string) *Client {
	t.Helper()
	client, err := NewClient(Config{APIKey: "service-key", HTTPClient: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(answer))}, nil
	})}})
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func TestServiceBatchNeedsEveryIDExactlyOnce(t *testing.T) {
	const one, two = `{"jsonrpc":"2.0","id":1,"result":"x"}`, `{"jsonrpc":"2.0","id":2,"result":"x"}`
	for label, answer := range map[string]string{
		"incomplete": "[" + one + "]", "repeated": "[" + one + "," + one + "]", "extra": "[" + one + "," + two + "," + `{"jsonrpc":"2.0","id":3,"result":"x"}` + "]",
		"no array": one, "null": "null", "null item": "[" + one + ",null]",
	} {
		for chain := range serviceNamespaces(batchAnswerClient(t, answer)) {
			// A new client numbers its calls from 1.
			_, err := serviceNamespaces(batchAnswerClient(t, answer))[chain].Batch(context.Background(), []BatchCall{{Method: "a"}, {Method: "b"}})
			requireErrorKind(t, chain+" "+label, err, ErrorInvalidResponse)
		}
	}
}

func TestServiceBatchErrorsAreRaisedWithoutTheAPIKey(t *testing.T) {
	const failure = `"error":{"code":-32600,"message":"no service-key","data":{"key":"service-key"}}}`
	for label, answer := range map[string]string{
		"call": `[{"jsonrpc":"2.0","id":1,` + failure + "]", "batch": `{"jsonrpc":"2.0","id":null,` + failure,
	} {
		client := batchAnswerClient(t, answer)
		namespaces := serviceNamespaces(client)
		namespaces["tron"] = client.Tron.RPC.RPCNamespace
		for chain, namespace := range namespaces {
			_, err := namespace.Batch(context.Background(), []BatchCall{{Method: "a"}})
			requireErrorKind(t, chain+" "+label, err, ErrorRPC)
			sdkErr := err.(*Error)
			if sdkErr.Code != -32600 || strings.Contains(fmt.Sprintf("%v %s", err, sdkErr.Data), "service-key") {
				t.Fatalf("%s %s error = %v %s", chain, label, err, sdkErr.Data)
			}
		}
	}
}

func TestBitcoinGenericCallsKeepExactNumbersAndResponseBounds(t *testing.T) {
	result := `{"amount":0.10,"height":9007199254740993}`
	client, _ := serviceTestClient(t, Config{APIKey: "service-key"}, http.StatusOK, &result)
	var value any
	if err := client.Bitcoin.RPC.Raw(context.Background(), "getblock", nil, &value); err != nil {
		t.Fatal(err)
	}
	if want := (map[string]any{"amount": json.Number("0.10"), "height": json.Number("9007199254740993")}); !reflect.DeepEqual(value, want) {
		t.Fatalf("raw result = %#v", value)
	}
	result = strings.Repeat("[", bitcoinMaxDepth) + strings.Repeat("]", bitcoinMaxDepth)
	requireErrorKind(t, "too deep", client.Bitcoin.RPC.Raw(context.Background(), "getblock", nil, &value), ErrorInvalidResponse)
}

func TestNearReferencesSendEveryDocumentedForm(t *testing.T) {
	result := "{}"
	client, sent := serviceTestClient(t, Config{APIKey: "service-key"}, http.StatusOK, &result)
	ctx, rpc := context.Background(), client.Near.RPC
	final := NearFinal
	for kind, forms := range documentedVectors.NearSelectors {
		for _, form := range forms {
			*sent = nil
			var err error
			switch argument := nearTestArgument(t, kind, form.Argument).(type) {
			case []NearAccessKeyReference:
				_, err = rpc.ExperimentalSingleAccessKeyChanges(ctx, argument, NearBlockReference{Finality: &final})
			case NearBlockReference:
				_, err = rpc.ViewCode(ctx, "alice.near", argument)
			case NearBlockID:
				_, err = rpc.ExperimentalValidatorsOrdered(ctx, argument)
			case NearChunkReference:
				_, err = rpc.Chunk(ctx, argument)
			case NearEpochReference:
				_, err = rpc.Validators(ctx, argument)
			case NearTransactionReference:
				_, err = rpc.Tx(ctx, argument)
			case NearWaitUntil:
				_, err = rpc.SendTx(ctx, "c2lnbmVk", argument)
			}
			if err != nil || len(*sent) != 1 {
				t.Fatalf("%s %s: %v", kind, form.Argument, err)
			}
			var call struct{ Params map[string]json.RawMessage }
			if err := json.Unmarshal([]byte((*sent)[0].body), &call); err != nil {
				t.Fatal(err)
			}
			for name, want := range form.Params {
				if got, exists := call.Params[name]; !exists || !sameJSON(t, got, want) {
					t.Errorf("%s %s sent %s = %s, want %s", kind, form.Argument, name, got, want)
				}
			}
		}
	}
}

func TestNearRefusesInvalidArgumentsBeforeSending(t *testing.T) {
	result := "{}"
	client, sent := serviceTestClient(t, Config{APIKey: "service-key"}, http.StatusOK, &result)
	ctx, rpc := context.Background(), client.Near.RPC
	text, shard, final := "a", uint64(0), NearFinal
	block := &NearBlockID{Hash: &text}
	for label, call := range map[string]func() (any, error){
		"no block":         func() (any, error) { return rpc.ViewCode(ctx, "a", NearBlockReference{}) },
		"two blocks":       func() (any, error) { return rpc.ViewCode(ctx, "a", NearBlockReference{&final, block}) },
		"no block ID":      func() (any, error) { return rpc.GasPrice(ctx, NearBlockID{}) },
		"two block IDs":    func() (any, error) { return rpc.GasPrice(ctx, NearBlockID{&shard, &text}) },
		"no chunk":         func() (any, error) { return rpc.Chunk(ctx, NearChunkReference{}) },
		"two chunks":       func() (any, error) { return rpc.Chunk(ctx, NearChunkReference{&text, block, &shard}) },
		"no shard":         func() (any, error) { return rpc.Chunk(ctx, NearChunkReference{BlockID: block}) },
		"no epoch":         func() (any, error) { return rpc.Validators(ctx, NearEpochReference{}) },
		"two epochs":       func() (any, error) { return rpc.Validators(ctx, NearEpochReference{&text, block}) },
		"no sender":        func() (any, error) { return rpc.Tx(ctx, NearTransactionReference{Hash: &text}) },
		"two transactions": func() (any, error) { return rpc.Tx(ctx, NearTransactionReference{&text, &text, &text}) },
		"no public key": func() (any, error) {
			return rpc.ExperimentalSingleAccessKeyChanges(ctx, []NearAccessKeyReference{{AccountID: "a"}}, NearBlockReference{Finality: &final})
		},
		"wait status":      func() (any, error) { return rpc.SendTx(ctx, "a", "SOON") },
		"negative integer": func() (any, error) { return rpc.ExperimentalReceiptToTx(ctx, "a", -1) },
		"integer above u64": func() (any, error) {
			return rpc.ExperimentalReceiptToTx(ctx, "a", json.Number("18446744073709551616"))
		},
		"wrong option type": func() (any, error) { return rpc.ViewState(ctx, "a", "", NearBlockReference{Finality: &final}, "limit") },
		"one option extra":  func() (any, error) { return rpc.GasPrice(ctx, nil, nil) },
	} {
		_, err := call()
		requireErrorKind(t, label, err, ErrorConfig)
	}
	if len(*sent) != 0 {
		t.Fatalf("invalid arguments sent %d requests", len(*sent))
	}
}

func TestTronHTTPKeepsEveryDigit(t *testing.T) {
	result := `{"balance":9223372036854775807}`
	client, sent := serviceTestClient(t, Config{APIKey: "service-key"}, http.StatusOK, &result)
	value, err := client.Tron.Wallet.TriggerConstantContract(context.Background(), map[string]any{"call_value": int64(9223372036854775807)})
	if err != nil || !reflect.DeepEqual(value, map[string]any{"balance": json.Number("9223372036854775807")}) {
		t.Fatalf("result = %#v, %v", value, err)
	}
	if body := (*sent)[0].body; body != `{"call_value":9223372036854775807}` {
		t.Fatalf("body = %s", body)
	}
}

func TestTronHTTPDirectURLGetsThePathAndOnlyItsOwnQueryAndHeaders(t *testing.T) {
	result := "{}"
	config := Config{
		APIKey:  "service-key",
		Headers: http.Header{"X-Global": {"global"}},
		TronHTTP: &RPCEndpointConfig{
			HTTPURL: "https://node.example/v1/path%2Fsecret/?token=query%2Fsecret",
			Headers: http.Header{"X-Node": {"header-secret"}},
		},
	}
	client, sent := serviceTestClient(t, config, http.StatusOK, &result)
	if _, err := client.Tron.WalletSolidity.GetNowBlock(context.Background()); err != nil {
		t.Fatal(err)
	}
	request := (*sent)[0]
	if request.url != "https://node.example/v1/path%2Fsecret/walletsolidity/getnowblock?token=query%2Fsecret" || request.body != "{}" {
		t.Fatalf("sent %s to %s", request.body, request.url)
	}
	if request.headers.Get("X-Node") != "header-secret" || request.headers.Get("X-Global") != "" {
		t.Fatalf("headers = %v", request.headers)
	}
	if endpoint := client.Tron.Wallet.Endpoint(); endpoint != "https://node.example/" {
		t.Fatalf("endpoint = %q", endpoint)
	}
	wallet, solidity := client.Tron.Wallet, client.Tron.WalletSolidity
	if printed := fmt.Sprintf("%v %+v %#v %v %#v %+v %+v", wallet, wallet, wallet, solidity, solidity, client.Tron, config); strings.Contains(printed, "secret") {
		t.Fatalf("formatting leaked a secret: %s", printed)
	}
	// A direct HTTP API needs no API key.
	if _, err := NewClient(Config{TronHTTP: config.TronHTTP}); err != nil {
		t.Fatal(err)
	}
	_, err := NewClient(Config{TronHTTP: &RPCEndpointConfig{HTTPURL: "https://node.example", WebSocketURL: "wss://node.example"}})
	requireErrorKind(t, "WebSocket URL", err, ErrorConfig)
}

func TestTronHTTPIsNotConfiguredWithoutItsOwnEndpoint(t *testing.T) {
	result := "{}"
	direct := &RPCEndpointConfig{HTTPURL: "https://node.example/jsonrpc"}
	for label, config := range map[string]Config{"direct JSON-RPC": {APIKey: "service-key", TronRPC: direct}, "no API key": {NearRPC: direct}} {
		client, sent := serviceTestClient(t, config, http.StatusOK, &result)
		_, walletErr := client.Tron.Wallet.GetNowBlock(context.Background())
		_, solidityErr := client.Tron.WalletSolidity.GetNowBlock(context.Background())
		for _, err := range []error{walletErr, solidityErr} {
			requireErrorKind(t, label, err, ErrorNotConfigured)
			if namespace := err.(*Error).Namespace; namespace != "tron.wallet" {
				t.Fatalf("%s namespace = %q", label, namespace)
			}
		}
		if client.Tron.Wallet.Endpoint() != "" || len(*sent) != 0 {
			t.Fatalf("%s endpoint = %q, %d requests", label, client.Tron.Wallet.Endpoint(), len(*sent))
		}
	}
}

func TestTronHTTPReportsAFailureOnceAndReturnsAnErrorAnswer(t *testing.T) {
	result := `{"Error":"bad service-key"}`
	for _, status := range []int{http.StatusFound, http.StatusBadGateway} {
		client, sent := serviceTestClient(t, Config{APIKey: "service-key"}, status, &result)
		_, err := client.Tron.Wallet.BroadcastHex(context.Background(), "00")
		requireErrorKind(t, "HTTP failure", err, ErrorHTTP)
		if err.(*Error).Status != status || len(*sent) != 1 || strings.Contains(err.Error(), "service-key") {
			t.Fatalf("status %d = %v after %d requests", status, err, len(*sent))
		}
	}
	client, sent := serviceTestClient(t, Config{APIKey: "service-key"}, http.StatusOK, &result)
	if value, err := client.Tron.Wallet.GetAccount(context.Background(), "41"); err != nil || !reflect.DeepEqual(value, map[string]any{"Error": "bad service-key"}) {
		t.Fatalf("answer = %#v, %v", value, err)
	}
	*sent = nil
	for _, body := range []any{nil, "41", []string{"41"}} {
		_, err := client.Tron.Wallet.EstimateEnergy(context.Background(), body)
		requireErrorKind(t, "body that is no object", err, ErrorConfig)
	}
	if len(*sent) != 0 {
		t.Fatal("a body that is no object was sent")
	}
}

func TestZeroServiceClientsReturnAnErrorInsteadOfPanicking(t *testing.T) {
	ctx := context.Background()
	_, bitcoinErr := (&BitcoinRPCClient{}).GetChainTips(ctx)
	_, nearErr := (&NearRPCClient{}).NetworkInfo(ctx)
	_, walletErr := (&TronWalletClient{}).GetNowBlock(ctx)
	for label, err := range map[string]error{"bitcoin": bitcoinErr, "near": nearErr, "wallet": walletErr} {
		requireErrorKind(t, label, err, ErrorConfig)
	}
	if endpoint := (&TronWalletClient{}).Endpoint(); endpoint != "" {
		t.Fatalf("endpoint = %q", endpoint)
	}
}

func TestErrorsCarryNoSpellingOfADirectEndpointCredential(t *testing.T) {
	echoes := []string{
		"alpha+one%2Ftwo", "alpha+one/two", "alpha%2Bone%2ftwo", "bravo%2Fthree",
		"bravo/three", "charlie%2Ffour", "charlie/four", "delta-five", "echo-six",
		"fox6", "%3Dfox6", "%2Ffox6", `\u0026fox6`, `\nfox6`,
	}
	revert := fmt.Sprintf("0x08c379a0%064d", 1)
	data, err := json.Marshal(append([]string{revert}, echoes...))
	if err != nil {
		t.Fatal(err)
	}
	failure := fmt.Sprintf(`"error":{"code":-32000,"message":%q,"data":%s}`, strings.Join(echoes, " "), data)
	wholeBatch := false
	endpoint := &RPCEndpointConfig{
		HTTPURL: "https://node.example/evm/1/alpha+one%2Ftwo?bravo%2Fthree&key=charlie%2Ffour&tag=fox6",
		Headers: http.Header{"Authorization": {"Token delta-five"}, "X-Node-Key": {"Bearer echo-six"}},
	}
	client, err := NewClient(Config{
		AvalancheCRPC: endpoint, BitcoinRPC: endpoint, EthereumRPC: endpoint, NearRPC: endpoint,
		PolygonRPC: endpoint, SolanaRPC: endpoint, TronRPC: endpoint,
		HTTPClient: &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
			var calls []struct {
				ID uint64 `json:"id"`
			}
			body, err := io.ReadAll(request.Body)
			if err != nil {
				return nil, err
			}
			answer := `{"jsonrpc":"2.0","id":null,` + failure + `}`
			if isBatch := body[0] == '['; !isBatch || !wholeBatch {
				if !isBatch {
					body = append(append([]byte("["), body...), ']')
				}
				if err := json.Unmarshal(body, &calls); err != nil {
					return nil, err
				}
				answer = fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,%s}`, calls[0].ID, failure)
				if isBatch {
					answer = "[" + answer + "]"
				}
			}
			return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(answer))}, nil
		})},
	})
	if err != nil {
		t.Fatal(err)
	}
	for chain, rpc := range map[string]*RPCNamespace{
		"avalanche": client.Avalanche.RPC.RPCNamespace, "bitcoin": client.Bitcoin.RPC.RPCNamespace,
		"ethereum": client.Ethereum.RPC.RPCNamespace, "near": client.Near.RPC.RPCNamespace,
		"polygon": client.Polygon.RPC.RPCNamespace, "solana": client.Solana.RPC.RPCNamespace,
		"tron": client.Tron.RPC.RPCNamespace,
	} {
		var raw json.RawMessage
		wholeBatch = false
		callErr := rpc.Raw(context.Background(), "a", nil, &raw)
		_, itemErr := rpc.Batch(context.Background(), []BatchCall{{Method: "a"}})
		wholeBatch = true
		_, batchErr := rpc.Batch(context.Background(), []BatchCall{{Method: "a"}})
		for index, err := range []error{callErr, itemErr, batchErr} {
			var failed *Error
			if !errors.As(err, &failed) {
				t.Fatalf("%s error = %v", chain, err)
			}
			// These three clients read a single error for a whole batch as malformed.
			if index == 2 && (chain == "avalanche" || chain == "ethereum" || chain == "solana") {
				if failed.Kind != ErrorInvalidResponse || failed.Data != nil {
					t.Fatalf("%s error = %+v, want an invalid response", chain, err)
				}
			} else if failed.Kind != ErrorRPC || !strings.Contains(string(failed.Data), revert) {
				t.Fatalf("%s error = %+v, want the JSON-RPC error with its revert data", chain, err)
			}
			rendered := fmt.Sprintf("%v %+v %s", err, err, failed.Data)
			for _, secret := range []string{"alpha", "bravo", "charlie", "delta", "echo", "fox6"} {
				if strings.Contains(rendered, secret) {
					t.Errorf("%s error leaked a credential: %s", chain, rendered)
				}
			}
		}
	}
}
