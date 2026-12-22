package erpc

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

// The result a node answers with, for each method whose Go result is not
// json.RawMessage. A second value is the null the method also answers with.
var solanaTypedResults = map[string][]string{
	"getAccountInfo":                    {`{"context":{"slot":7},"value":null}`},
	"getBalance":                        {`{"context":{"slot":7},"value":18446744073709551615}`},
	"getBlockHeight":                    {`9007199254740993`},
	"getBlockTime":                      {`1766400000`, `null`},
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
	"getTransactionCount":               {`268435456`},
	"isBlockhashValid":                  {`{"context":{"slot":7},"value":true}`},
	"minimumLedgerSlot":                 {`1234`},
	"requestAirdrop":                    {`"signature"`},
	"sendTransaction":                   {`"signature"`},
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
		for _, result = range results {
			for _, withOption := range []bool{false, true} {
				arguments, params := solanaArguments(method.Type(), withOption)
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
				if want, _ := json.Marshal(params); !sameJSON(t, call.Params, want) {
					t.Errorf("%s params = %s, want %s", wire, call.Params, want)
				}
			}
		}
	}
}

// solanaArguments gives each required parameter its own value, so that two
// swapped ones are seen. A nil list is sent as an empty one.
func solanaArguments(method reflect.Type, withOption bool) ([]reflect.Value, []any) {
	arguments, params := []reflect.Value{reflect.ValueOf(context.Background())}, []any{}
	required := method.NumIn()
	if method.IsVariadic() {
		required--
	}
	for i := 1; i < required; i++ {
		var argument, param any
		switch method.In(i).Kind() {
		case reflect.Uint64:
			argument, param = uint64(100+i), 100+i
		case reflect.String:
			argument, param = strings.Repeat("a", i), strings.Repeat("a", i)
		case reflect.Slice:
			argument, param = []string(nil), []string{}
		default:
			argument, param = map[string]any{"position": i}, map[string]any{"position": i}
		}
		arguments, params = append(arguments, reflect.ValueOf(argument)), append(params, param)
	}
	if withOption && method.IsVariadic() {
		option := map[string]any{"commitment": "confirmed"}
		arguments, params = append(arguments, reflect.ValueOf(option)), append(params, option)
	}
	return arguments, params
}
