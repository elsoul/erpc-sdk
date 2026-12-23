package erpc

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/elsoul/erpc-sdk/packages/go/suirpcv2"
)

type suiMessageVector struct {
	WireOperation string `json:"wireOperation"`
	Side          string `json:"side"`
	Message       string `json:"message"`
	Hex           string `json:"hex"`
}

var suiVectors = func() (vectors struct {
	Methods []struct {
		WireOperation   string `json:"wireOperation"`
		PublicOperation string `json:"publicOperation"`
	} `json:"methods"`
	Cases []suiMessageVector `json:"cases"`
}) {
	data, err := os.ReadFile("../../registry/fixtures/sui-rpc-v2-vectors.json")
	if err != nil {
		panic(err)
	}
	if err := json.Unmarshal(data, &vectors); err != nil {
		panic(err)
	}
	return vectors
}()

// suiMethodOf returns the typed method that calls a path.
func suiMethodOf(t *testing.T, client *SuiGRPCWebClient, wireOperation string) reflect.Value {
	t.Helper()
	for _, method := range suiVectors.Methods {
		if method.WireOperation == wireOperation {
			name := strings.ToUpper(method.PublicOperation[:1]) + method.PublicOperation[1:]
			return reflect.ValueOf(client).MethodByName(name)
		}
	}
	t.Fatalf("no method calls %s", wireOperation)
	return reflect.Value{}
}

// decode reads the vector into a new message of the type its method uses.
func (vector suiMessageVector) decode(t *testing.T) reflect.Value {
	t.Helper()
	method := suiMethodOf(t, &SuiGRPCWebClient{}, vector.WireOperation).Type()
	pointer := method.In(1)
	if vector.Side == "response" {
		pointer = method.Out(0)
	}
	if pointer.Elem().Name() != vector.Message {
		t.Fatalf("%s uses %s for its %s, want %s", vector.WireOperation, pointer, vector.Side, vector.Message)
	}
	message := reflect.New(pointer.Elem())
	if err := decodeSuiMessage(mustSuiHex(t, vector.Hex), message.Elem(), 0, suiTestBudget()); err != nil {
		t.Fatalf("%s: %v", vector.Message, err)
	}
	return message
}

func suiMessageHex(t *testing.T, message reflect.Value) string {
	t.Helper()
	payload, err := encodeSuiMessage(message, message.Type().Elem().Name(), 0)
	if err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(payload)
}

func TestSuiMessagesRoundTripEveryVector(t *testing.T) {
	for i, vector := range suiVectors.Cases {
		if got := suiMessageHex(t, vector.decode(t)); got != vector.Hex {
			t.Errorf("case %d, %s = %s, want %s", i, vector.Message, got, vector.Hex)
		}
	}
}

func TestSuiMessageFieldsHoldTheirValues(t *testing.T) {
	message := suirpcv2.ExecutionError{
		Description: new("no gas"),
		Command:     new(^uint64(0)),
		Kind:        new(suirpcv2.ExecutionErrorKindInsufficientGas),
		IndexError:  &suirpcv2.IndexError{Index: new(uint32(7))},
	}
	if got := suiMessageHex(t, reflect.ValueOf(&message)); got != "0a066e6f2067617310ffffffffffffffffff0118014a020807" {
		t.Fatalf("encoded = %s", got)
	}
	values := suirpcv2.Struct{Fields: map[string]*suirpcv2.Value{"b": {NumberValue: new(0.5)}, "a": {BoolValue: new(false)}}}
	if got := suiMessageHex(t, reflect.ValueOf(&values)); got != "0a070a0161120220000a0e0a01621209"+"11000000000000e03f" {
		t.Fatalf("encoded map = %s", got)
	}
}

func suiTestBudget() *int { return new(suiMaxMemory) }

func TestSuiMessageWireRules(t *testing.T) {
	for _, testCase := range []struct {
		name, payload string
		want          any
	}{
		{"skips a field it does not know", "0a01612801", &suirpcv2.FieldMask{Paths: []string{"a"}}},
		{"keeps the last member of a oneof", "2a01613201ff", &suirpcv2.CleverError{Raw: []byte{255}}},
		{"reads repeated numbers one by one", "10011002", &suirpcv2.AllowedProposers{Proposers: []uint32{1, 2}}},
		{"reads repeated numbers packed", "12020102", &suirpcv2.AllowedProposers{Proposers: []uint32{1, 2}}},
		{"merges a message sent in two parts", "12030a016112030a0162", &suirpcv2.GetTransactionRequest{ReadMask: &suirpcv2.FieldMask{Paths: []string{"a", "b"}}}},
		{"keeps an enum number it does not know", "10e707", &suirpcv2.UserSignature{Scheme: new(suirpcv2.SignatureScheme(999))}},
		{"fills the fields that have no presence", "", &suirpcv2.Timestamp{}},
		{"reads negative numbers", "08ffffffffffffffffff0110ffffffffffffffffff01", &suirpcv2.Timestamp{Seconds: -1, Nanos: -1}},
		{"keeps bytes that are present and empty", "3200", &suirpcv2.CleverError{Raw: []byte{}}},
		{"gives a map entry without a value an empty one", "0a030a0161", &suirpcv2.Struct{Fields: map[string]*suirpcv2.Value{"a": {}}}},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			message := reflect.New(reflect.TypeOf(testCase.want).Elem())
			if err := decodeSuiMessage(mustSuiHex(t, testCase.payload), message.Elem(), 0, suiTestBudget()); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(message.Interface(), testCase.want) {
				t.Fatalf("decoded = %+v, want %+v", message.Interface(), testCase.want)
			}
		})
	}
	nested := func(levels int) []byte {
		var payload []byte
		for range levels {
			payload = msg(6, msg(1, payload))
		}
		return payload
	}
	if err := decodeSuiMessage(nested(50), reflect.ValueOf(new(suirpcv2.Value)).Elem(), 0, suiTestBudget()); err != nil {
		t.Fatalf("100 levels: %v", err)
	}
	for name, payload := range map[string][]byte{
		"a truncated length":       {0x0a, 0xff},
		"a wrong wire type":        {0x08, 0x01},
		"bytes that are not UTF-8": {0x0a, 0x01, 0xff},
	} {
		if err := decodeSuiMessage(payload, reflect.ValueOf(new(suirpcv2.FieldMask)).Elem(), 0, suiTestBudget()); !isSuiError(err, ErrorInvalidResponse) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for name, payload := range map[string][]byte{
		"a wrong wire type in a map entry": {0x0a, 0x02, 0x10, 0x01},
	} {
		if err := decodeSuiMessage(payload, reflect.ValueOf(new(suirpcv2.Struct)).Elem(), 0, suiTestBudget()); !isSuiError(err, ErrorInvalidResponse) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if err := decodeSuiMessage(nested(51), reflect.ValueOf(new(suirpcv2.Value)).Elem(), 0, suiTestBudget()); !isSuiError(err, ErrorInvalidResponse) {
		t.Errorf("102 levels: %v", err)
	}
}

func TestSuiResponseOver256MiBInMemoryIsRefused(t *testing.T) {
	for _, testCase := range []struct {
		name    string
		message any
		unit    []byte
		count   int
	}{
		{"empty validators", new(suirpcv2.ValidatorSet), []byte{0x12, 0x00}, 900_000},
		{"JSON objects with one member", new(suirpcv2.ListValue), []byte{0x0a, 0x04, 0x2a, 0x02, 0x0a, 0x00}, 1_200_000},
	} {
		payload := bytes.Repeat(testCase.unit, testCase.count)
		if err := decodeSuiMessage(payload, reflect.ValueOf(testCase.message).Elem(), 0, suiTestBudget()); !isSuiError(err, ErrorInvalidResponse) {
			t.Errorf("%s: %v", testCase.name, err)
		}
		if err := decodeSuiMessage(payload[:len(payload)/100], reflect.ValueOf(testCase.message).Elem(), 0, suiTestBudget()); err != nil {
			t.Errorf("a hundredth of the %s: %v", testCase.name, err)
		}
	}
}

func TestSuiEnumNames(t *testing.T) {
	if got := suirpcv2.ExecutionErrorKindInsufficientGas.String(); got != "INSUFFICIENT_GAS" {
		t.Errorf("known value = %q", got)
	}
	if got := suirpcv2.ExecutionErrorKind(999).String(); got != "999" {
		t.Errorf("unknown value = %q", got)
	}
}

func isSuiError(err error, kind ErrorKind) bool {
	var sdkErr *Error
	return errors.As(err, &sdkErr) && sdkErr.Kind == kind
}

type suiSentRequest struct{ url, authorization, body string }

// suiAnswer returns a hosted client whose every request gets the same answer.
func suiAnswer(t *testing.T, status int, headers map[string]string, body []byte) (*SuiGRPCWebClient, *[]suiSentRequest) {
	t.Helper()
	sent := new([]suiSentRequest)
	client, err := NewClient(Config{
		APIKey:  "sui-key",
		Headers: http.Header{"X-Tenant": {" tenant-secret "}},
		HTTPClient: &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
			payload, err := io.ReadAll(request.Body)
			if err != nil {
				return nil, err
			}
			*sent = append(*sent, suiSentRequest{request.URL.String(), request.Header.Get("Authorization"), hex.EncodeToString(payload)})
			header := http.Header{"Content-Type": {SuiGRPCWebContentType}}
			for name, value := range headers {
				header.Set(name, value)
			}
			return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(bytes.NewReader(body)), Request: request}, nil
		})},
	})
	if err != nil {
		t.Fatal(err)
	}
	return client.Sui.GRPC, sent
}

func suiTestFrame(flag byte, payload []byte) []byte {
	length := len(payload)
	return append([]byte{flag, byte(length >> 24), byte(length >> 16), byte(length >> 8), byte(length)}, payload...)
}

func suiTestAnswer(message []byte, trailer string) []byte {
	return append(suiTestFrame(0, message), suiTestFrame(0x80, []byte(trailer))...)
}

func TestSuiMethodsPostTheirMessageOnce(t *testing.T) {
	for _, method := range suiVectors.Methods {
		t.Run(method.PublicOperation, func(t *testing.T) {
			vector := func(side string) suiMessageVector {
				return suiVectors.Cases[slices.IndexFunc(suiVectors.Cases, func(vector suiMessageVector) bool {
					return vector.WireOperation == method.WireOperation && vector.Side == side
				})]
			}
			request, response := vector("request"), vector("response")
			client, sent := suiAnswer(t, http.StatusOK, nil, suiTestAnswer(mustSuiHex(t, response.Hex), "grpc-status: 0\r\n"))
			results := suiMethodOf(t, client, method.WireOperation).Call([]reflect.Value{reflect.ValueOf(t.Context()), request.decode(t)})
			if err := results[1].Interface(); err != nil {
				t.Fatal(err)
			}
			if got := suiMessageHex(t, results[0]); got != response.Hex {
				t.Errorf("response = %s, want %s", got, response.Hex)
			}
			want := []suiSentRequest{{"https://sui.erpc.global" + method.WireOperation, "Bearer sui-key", hex.EncodeToString(suiTestFrame(0, mustSuiHex(t, request.Hex)))}}
			if !slices.Equal(*sent, want) {
				t.Errorf("sent %+v, want %+v", *sent, want)
			}
		})
	}
}

func TestSuiGRPCWebMethodsListsEveryDocumentedPathOnce(t *testing.T) {
	want := []string{
		"/sui.rpc.v2.LedgerService/GetServiceInfo", "/sui.rpc.v2.LedgerService/GetObject",
		"/sui.rpc.v2.StateService/GetBalance",
	}
	for _, method := range suiVectors.Methods {
		if !slices.Contains(want, method.WireOperation) {
			want = append(want, method.WireOperation)
		}
	}
	if len(want) != 19 || !slices.Equal(SuiGRPCWebMethods, want) {
		t.Fatalf("methods = %q, want %q", SuiGRPCWebMethods, want)
	}
}

func TestSuiRequestMistakesAreRefusedBeforeSending(t *testing.T) {
	client, sent := suiAnswer(t, http.StatusOK, nil, nil)
	endless := &suirpcv2.Value{}
	endless.ListValue = &suirpcv2.ListValue{Values: []*suirpcv2.Value{endless}}
	for _, testCase := range []struct {
		message string
		call    func(context.Context) error
	}{
		{"Sui GetTransactionRequest must be a message, not nil", func(ctx context.Context) error {
			_, err := client.GetTransaction(ctx, nil)
			return err
		}},
		{"Sui GetTransactionRequest.Digest must be valid UTF-8", func(ctx context.Context) error {
			_, err := client.GetTransaction(ctx, &suirpcv2.GetTransactionRequest{Digest: new("\xff")})
			return err
		}},
		{"Sui GetCheckpointRequest must be given only one of SequenceNumber and Digest", func(ctx context.Context) error {
			_, err := client.GetCheckpoint(ctx, &suirpcv2.GetCheckpointRequest{SequenceNumber: new(uint64(0)), Digest: new("")})
			return err
		}},
		{"Sui ExecuteTransactionRequest.Signatures[1] must be a message, not nil", func(ctx context.Context) error {
			_, err := client.ExecuteTransaction(ctx, &suirpcv2.ExecuteTransactionRequest{Signatures: []*suirpcv2.UserSignature{{}, nil}})
			return err
		}},
		{"must be nested at most 100 levels deep", func(ctx context.Context) error {
			_, err := client.ExecuteTransaction(ctx, &suirpcv2.ExecuteTransactionRequest{Transaction: &suirpcv2.Transaction{
				Kind: &suirpcv2.TransactionKind{ProgrammableTransaction: &suirpcv2.ProgrammableTransaction{Inputs: []*suirpcv2.Input{{Literal: endless}}}},
			}})
			return err
		}},
		{"Sui request exceeds the supported size", func(ctx context.Context) error {
			_, err := client.ExecuteTransaction(ctx, &suirpcv2.ExecuteTransactionRequest{Transaction: &suirpcv2.Transaction{Bcs: &suirpcv2.Bcs{Value: make([]byte, suiMaxRequestBytes-5)}}})
			return err
		}},
	} {
		if err := testCase.call(t.Context()); !isSuiError(err, ErrorConfig) || !strings.Contains(err.Error(), testCase.message) {
			t.Errorf("error = %v, want %q", err, testCase.message)
		}
	}
	if len(*sent) != 0 {
		t.Errorf("sent %d requests", len(*sent))
	}
}

func TestSuiStatusIsTheServersError(t *testing.T) {
	const text = "no%20object for sui-key, tenant-secret%20or%20%E2%9C%93"
	const trailer = "grpc-status: 5\r\ngrpc-message: " + text + "\r\n"
	for _, testCase := range []struct {
		name    string
		headers map[string]string
		body    []byte
	}{
		{"trailer after a message", nil, suiTestAnswer(nil, trailer)},
		{"trailer alone", nil, suiTestFrame(0x80, []byte(trailer))},
		{"HTTP headers", map[string]string{"Grpc-Status": "5", "Grpc-Message": text}, nil},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			client, sent := suiAnswer(t, http.StatusOK, testCase.headers, testCase.body)
			_, message := client.GetTransaction(t.Context(), &suirpcv2.GetTransactionRequest{Digest: new("a")})
			_, info := client.GetServiceInfo(t.Context())
			_, object := client.GetObject(t.Context(), "0x5", nil)
			_, balance := client.GetBalance(t.Context(), "0x5", "0x2::sui::SUI")
			want := &Error{Kind: ErrorRPC, Code: 5, Message: "no object for [REDACTED], [REDACTED] or ✓"}
			for i, err := range []error{message, info, object, balance} {
				if !reflect.DeepEqual(err, error(want)) {
					t.Errorf("call %d: error = %#v, want %#v", i, err, want)
				}
			}
			if len(*sent) != 4 {
				t.Errorf("sent %d requests", len(*sent))
			}
		})
	}
}

func TestASuiTrailerHasNamesInLowerCaseAndValuesWithoutControlCharacters(t *testing.T) {
	for line, valid := range map[string]bool{"x-extra: 1": true, "X-Extra: 1": false, "x-extra: \x7f": false} {
		if _, err := suiReadTrailer([]byte("grpc-status: 0\r\n" + line + "\r\n")); (err == nil) != valid {
			t.Errorf("%q: %v", line, err)
		}
	}
}

func TestSuiServerErrorOver8KiBInTheHTTPHeadersIsRefused(t *testing.T) {
	client, _ := suiAnswer(t, http.StatusOK, map[string]string{"Grpc-Status": "5", "Grpc-Message": strings.Repeat("a", 8193)}, nil)
	if _, err := client.GetTransaction(t.Context(), &suirpcv2.GetTransactionRequest{}); !isSuiError(err, ErrorInvalidResponse) {
		t.Errorf("error = %v", err)
	}
}

func TestSuiTransactionIsSentOnceWhenTheEndpointFails(t *testing.T) {
	client, sent := suiAnswer(t, http.StatusBadGateway, nil, nil)
	_, err := client.ExecuteTransaction(t.Context(), &suirpcv2.ExecuteTransactionRequest{Transaction: &suirpcv2.Transaction{Bcs: &suirpcv2.Bcs{Value: []byte{1}}}})
	var sdkErr *Error
	if !errors.As(err, &sdkErr) || sdkErr.Status != http.StatusBadGateway || len(*sent) != 1 {
		t.Fatalf("error = %v after %d requests", err, len(*sent))
	}
}
