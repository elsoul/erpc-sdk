package erpc

import (
	"context"
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// The result a node answers with, for each method whose Go result is not
// json.RawMessage. A second value is the null the method also answers with.
var solanaTypedResults = map[string][]string{
	"getAccountInfo":                    {`{"context":{"slot":7},"value":null}`},
	"getBalance":                        {`{"context":{"slot":7},"value":18446744073709551615}`},
	"getBlockHeight":                    {`9007199254740993`},
	"getBlockTime":                      {`1766400000`, `-1`, `null`},
	"getBlocks":                         {`[5,9007199254740993]`},
	"getBlocksWithLimit":                {`[5,6]`},
	"getFeeForMessage":                  {`{"context":{"slot":7},"value":5000}`, `{"context":{"slot":7},"value":null}`},
	"getFirstAvailableBlock":            {`250000`},
	"getGenesisHash":                    {`"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"`},
	"getHealth":                         {`"ok"`},
	"getMaxRetransmitSlot":              {`1234`},
	"getMaxShredInsertSlot":             {`1234`},
	"getMinimumBalanceForRentExemption": {`890880`},
	"getMultipleAccounts":               {`{"context":{"slot":7},"value":[{"lamports":1},null]}`},
	"getSlot":                           {`1234`},
	"getSlotLeader":                     {`"leader"`},
	"getSlotLeaders":                    {`["one","two"]`},
	"getStakeMinimumDelegation":         {`{"context":{"slot":7},"value":1000000000}`},
	"getTransactionCount":               {`9007199254740993`},
	"isBlockhashValid":                  {`{"context":{"slot":7},"value":true}`},
	"minimumLedgerSlot":                 {`1234`},
	"requestAirdrop":                    {`"signature"`},
	"sendTransaction":                   {`"signature"`},
}

// The parameters each method requires, each with its own value, so that a
// missing or a swapped one is seen. A method not listed here requires none.
var solanaRequiredParams = map[string]string{
	"getAccountInfo":                    `["address"]`,
	"getBalance":                        `["address"]`,
	"getBlock":                          `[430]`,
	"getBlockCommitment":                `[430]`,
	"getBlockTime":                      `[430]`,
	"getBlocks":                         `[430]`,
	"getBlocksWithLimit":                `[430,5]`,
	"getFeeForMessage":                  `["message"]`,
	"getInflationReward":                `[["one","two"]]`,
	"getMinimumBalanceForRentExemption": `[165]`,
	"getMultipleAccounts":               `[["one","two"]]`,
	"getParsedTransaction":              `["signature"]`,
	"getPriorityFeeEstimate":            `[{"accountKeys":["one"]}]`,
	"getProgramAccounts":                `["program"]`,
	"getProgramAccountsV2":              `["program",{"limit":10}]`,
	"getSignatureStatuses":              `[["one","two"]]`,
	"getSignaturesForAddress":           `["address"]`,
	"getSlotLeaders":                    `[430,5]`,
	"getTokenAccountBalance":            `["address"]`,
	"getTokenAccountsByDelegate":        `["delegate",{"mint":"mint"}]`,
	"getTokenAccountsByOwner":           `["owner",{"mint":"mint"}]`,
	"getTokenLargestAccounts":           `["mint"]`,
	"getTokenSupply":                    `["mint"]`,
	"getTransaction":                    `["signature"]`,
	"isBlockhashValid":                  `["blockhash"]`,
	"requestAirdrop":                    `["address",1000000000]`,
	"sendTransaction":                   `["transaction"]`,
	"simulateTransaction":               `["transaction"]`,
}

func TestSolanaHasATypedMethodForEveryStandardMethod(t *testing.T) {
	var sent []string
	result := "null"
	client := documentedTestClient(t, Config{APIKey: "documented-key"}, &sent, func(documentedCall) string { return `"result":` + result })
	defer client.Close()
	rpc := reflect.ValueOf(client.Solana.RPC)
	raw := reflect.TypeFor[json.RawMessage]()
	for _, wire := range SolanaRPCMethods {
		method := rpc.MethodByName(strings.ToUpper(wire[:1]) + wire[1:])
		if !method.IsValid() {
			t.Errorf("no typed method for %s", wire)
			continue
		}
		results, typed := solanaTypedResults[wire]
		if typed == (method.Type().Out(0) == raw) {
			t.Errorf("%s returns %v: list its result in solanaTypedResults", wire, method.Type().Out(0))
		}
		if !typed {
			results = []string{`{"total":9007199254740993}`, `null`}
		}
		params := []json.RawMessage{}
		if required, ok := solanaRequiredParams[wire]; ok {
			if err := json.Unmarshal([]byte(required), &params); err != nil {
				t.Fatal(err)
			}
		}
		for _, result = range results {
			for _, withOption := range []bool{false, true} {
				arguments, want := solanaArguments(t, method.Type(), params, withOption), params
				if withOption && method.Type().IsVariadic() {
					want = append(slices.Clone(params), json.RawMessage(`{"commitment":"confirmed"}`))
				}
				sent = nil
				out := method.Call(arguments)
				if err, _ := out[1].Interface().(error); err != nil {
					t.Fatalf("%s: %v", wire, err)
				}
				encoded, _ := json.Marshal(out[0].Interface())
				if !sameJSON(t, encoded, []byte(result)) {
					t.Errorf("%s = %s, want %s", wire, encoded, result)
				}
				var call documentedCall
				if len(sent) != 1 || json.Unmarshal([]byte(sent[0]), &call) != nil || call.Method != wire {
					t.Fatalf("%s sent %q", wire, sent)
				}
				if want, _ := json.Marshal(want); !sameJSON(t, call.Params, want) {
					t.Errorf("%s params = %s, want %s", wire, call.Params, want)
				}
			}
		}
	}
}

// solanaArguments reads the parameters into the types of the method.
func solanaArguments(t *testing.T, method reflect.Type, params []json.RawMessage, withOption bool) []reflect.Value {
	t.Helper()
	required := method.NumIn() - 1
	if method.IsVariadic() {
		required--
	}
	if required != len(params) {
		t.Fatalf("%v requires %d parameters, want %d", method, required, len(params))
	}
	arguments := []reflect.Value{reflect.ValueOf(context.Background())}
	for i, param := range params {
		argument := reflect.New(method.In(i + 1))
		if err := json.Unmarshal(param, argument.Interface()); err != nil {
			t.Fatalf("%v: %v", method, err)
		}
		arguments = append(arguments, argument.Elem())
	}
	if withOption && method.IsVariadic() {
		arguments = append(arguments, reflect.ValueOf(map[string]any{"commitment": "confirmed"}))
	}
	return arguments
}

func TestSolanaSendsANilListAsAnEmptyOne(t *testing.T) {
	var sent []string
	client := documentedTestClient(t, Config{APIKey: "documented-key"}, &sent, func(documentedCall) string { return `"result":null` })
	defer client.Close()
	_, _ = client.Solana.RPC.GetInflationReward(t.Context(), nil)
	_, _ = client.Solana.RPC.GetMultipleAccounts(t.Context(), nil)
	_, _ = client.Solana.RPC.GetSignatureStatuses(t.Context(), nil)
	if len(sent) != 3 {
		t.Fatalf("sent %q", sent)
	}
	for _, body := range sent {
		var call documentedCall
		if json.Unmarshal([]byte(body), &call) != nil || !sameJSON(t, call.Params, []byte(`[[]]`)) {
			t.Errorf("sent %s", body)
		}
	}
}
