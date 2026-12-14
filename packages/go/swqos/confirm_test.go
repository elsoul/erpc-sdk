package swqos

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"sync"
	"testing"
	"time"

	erpc "github.com/elsoul/erpc-sdk/packages/go"
)

// answer is what a stand-in RPC reads out: the slot of the bank that answered
// and the value it found.
type answer struct {
	slot  uint64
	value any
}

// landingRPC is a stand-in RPC for landing reads. Each list answers its reads
// in order and repeats its last answer. A status read must say whether it
// searches transaction history and a blockhash read must ask for processed or
// finalized commitment; any other read gets an RPC error.
type landingRPC struct {
	// statuses answers getSignatureStatuses with searchTransactionHistory
	// false; its values are a status object or nil.
	statuses []answer
	// history answers getSignatureStatuses with searchTransactionHistory true.
	history []answer
	// processed and finalized answer isBlockhashValid at that commitment; their
	// values are bools.
	processed, finalized []answer
}

// withoutStatus is an RPC that has no status for the transaction in any read.
func withoutStatus(processed, finalized []answer, slot uint64) landingRPC {
	return landingRPC{
		statuses:  []answer{{500, nil}, {slot, nil}},
		history:   []answer{{slot, nil}},
		processed: processed,
		finalized: finalized,
	}
}

func valid(slot uint64, isValid bool) answer { return answer{slot, isValid} }

func seen(slot uint64, status, failure string) json.RawMessage {
	raw, _ := json.Marshal(map[string]any{
		"slot": slot, "confirmations": nil, "err": json.RawMessage(failure), "confirmationStatus": status,
	})
	return raw
}

// rpcCall is the part of a JSON-RPC request the stand-in RPC reads.
type rpcCall struct {
	ID     json.RawMessage   `json:"id"`
	Method string            `json:"method"`
	Params []json.RawMessage `json:"params"`
}

// landingRead names the read a request made: status, history (a status read
// that searches transaction history), processed or finalized (blockhash reads
// at that commitment), or the method name of any other request.
func landingRead(body rpcCall) string {
	var options struct {
		History    *bool   `json:"searchTransactionHistory"`
		Commitment *string `json:"commitment"`
	}
	if len(body.Params) > 1 {
		_ = json.Unmarshal(body.Params[1], &options)
	}
	switch {
	case body.Method == "getSignatureStatuses" && options.History != nil && *options.History:
		return "history"
	case body.Method == "getSignatureStatuses" && options.History != nil:
		return "status"
	case body.Method == "isBlockhashValid" && options.Commitment != nil:
		return *options.Commitment
	}
	return body.Method
}

// serve starts the stand-in RPC and returns a Solana client pointed at it and
// the reads it receives, in order.
func (rpc landingRPC) serve(t *testing.T) (*erpc.SolanaClient, func() []string) {
	t.Helper()
	var (
		mu    sync.Mutex
		reads []string
		next  = map[string]int{}
	)
	lists := map[string][]answer{
		"status": rpc.statuses, "history": rpc.history, "processed": rpc.processed, "finalized": rpc.finalized,
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body rpcCall
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("request body: %v", err)
			return
		}
		read := landingRead(body)
		mu.Lock()
		reads = append(reads, read)
		list, known := lists[read]
		var picked answer
		if known {
			picked = list[min(next[read], len(list)-1)]
			next[read]++
		}
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if !known {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0", "id": body.ID,
				"error": map[string]any{"code": -32602, "message": "refused read: " + read},
			})
			return
		}
		value := picked.value
		if read == "status" || read == "history" {
			value = []any{picked.value}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"jsonrpc": "2.0", "id": body.ID,
			"result": map[string]any{"context": map[string]any{"slot": picked.slot}, "value": value},
		})
	}))
	t.Cleanup(server.Close)
	client, err := erpc.NewClient(erpc.Config{SolanaRPC: &erpc.RPCEndpointConfig{HTTPURL: server.URL}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client.Solana, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(reads)
	}
}

// receiptFor is the receipt of a shared check vector, as Send would return it.
func receiptFor(t *testing.T, vector string) *Receipt {
	t.Helper()
	checked, err := CheckTransaction(checkVector(t, vector))
	if err != nil {
		t.Fatal(err)
	}
	return &Receipt{transaction: checked}
}

// confirmAgainst reads a landing from rpc and returns it with the reads made.
func confirmAgainst(t *testing.T, vector string, rpc landingRPC, options ConfirmOptions) (Landing, []string) {
	t.Helper()
	solana, reads := rpc.serve(t)
	landing, err := Confirm(t.Context(), solana, receiptFor(t, vector), options)
	if err != nil {
		t.Fatalf("Confirm: %v", err)
	}
	return landing, reads()
}

func count(reads []string, read string) int {
	return len(slices.DeleteFunc(slices.Clone(reads), func(made string) bool { return made != read }))
}

func slotPointer(slot uint64) *uint64 { return &slot }

// shortConfirm has no initial wait for the blockhash read (a nanosecond has
// passed by the first read) and room for a few polls.
var shortConfirm = ConfirmOptions{
	Commitment:     CommitmentConfirmed,
	Timeout:        300 * time.Millisecond,
	PollInterval:   50 * time.Millisecond,
	InitialTimeout: time.Nanosecond,
}

// severalReads has room for many polls, for a test whose outcome needs several
// reads.
var severalReads = ConfirmOptions{
	Commitment:     CommitmentConfirmed,
	Timeout:        time.Second,
	PollInterval:   20 * time.Millisecond,
	InitialTimeout: time.Nanosecond,
}

func TestConfirmReportsLandedFailedAndTimedOut(t *testing.T) {
	options := ConfirmOptions{
		Timeout:        300 * time.Millisecond,
		PollInterval:   50 * time.Millisecond,
		InitialTimeout: 100 * time.Millisecond,
	}
	failure := `{"InstructionError":[0,"Custom"]}`
	cases := []struct {
		name   string
		status any
		want   Landing
	}{
		{"landed", seen(410, "confirmed", "null"), Landing{Kind: LandingLanded, Slot: 410, Commitment: CommitmentConfirmed}},
		{"failed", seen(411, "finalized", failure), Landing{Kind: LandingFailed, Slot: 411, Commitment: CommitmentFinalized, Error: json.RawMessage(failure)}},
		{"seen below the commitment", seen(412, "processed", "null"), Landing{Kind: LandingTimedOut, SeenInSlot: slotPointer(412)}},
		{"never seen", nil, Landing{Kind: LandingTimedOut}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rpc := landingRPC{
				statuses:  []answer{{500, c.status}},
				history:   []answer{{500, c.status}},
				processed: []answer{valid(500, true)},
				finalized: []answer{valid(500, true)},
			}
			landing, reads := confirmAgainst(t, "legacy_valid", rpc, options)
			if !reflect.DeepEqual(landing, c.want) {
				t.Errorf("landing = %+v, want %+v", landing, c.want)
			}
			for _, read := range reads {
				if read != "status" && read != "processed" {
					t.Errorf("read %q is more than the reads of a landing that is still open: %v", read, reads)
				}
			}
		})
	}
}

func TestABlockhashKnownOnlyAtProcessedIsNotReportedExpired(t *testing.T) {
	rpc := withoutStatus([]answer{valid(500, true)}, []answer{valid(500, false)}, 500)
	landing, _ := confirmAgainst(t, "legacy_valid", rpc, shortConfirm)
	if want := (Landing{Kind: LandingTimedOut}); !reflect.DeepEqual(landing, want) {
		t.Errorf("landing = %+v, want %+v", landing, want)
	}
}

func TestADurableNonceTransactionIsNeverReportedExpired(t *testing.T) {
	rpc := withoutStatus(
		[]answer{valid(500, true), valid(650, false)}, []answer{valid(610, false)}, 650)
	landing, reads := confirmAgainst(t, "legacy_durable_nonce", rpc, shortConfirm)
	if want := (Landing{Kind: LandingTimedOut}); !reflect.DeepEqual(landing, want) {
		t.Errorf("landing = %+v, want %+v", landing, want)
	}
	for _, read := range reads {
		if read != "status" {
			t.Errorf("a durable-nonce read made the blockhash read %q: %v", read, reads)
		}
	}
}

func TestABlockhashAlreadyExpiredAtTheFirstReadIsNotReportedExpired(t *testing.T) {
	// A transaction that landed long ago has left the RPC's recent status
	// cache, and its blockhash has expired since.
	rpc := withoutStatus([]answer{valid(500, false)}, []answer{valid(500, false)}, 500)
	landing, reads := confirmAgainst(t, "legacy_valid", rpc, shortConfirm)
	if want := (Landing{Kind: LandingTimedOut}); !reflect.DeepEqual(landing, want) {
		t.Errorf("landing = %+v, want %+v", landing, want)
	}
	if count(reads, "processed") == 0 || count(reads, "history") != 0 {
		t.Errorf("reads = %v, want processed reads and no history read", reads)
	}
}

func TestABlockhashSeenValidAndThenExpiredIsReportedExpired(t *testing.T) {
	options := ConfirmOptions{
		Commitment:     CommitmentConfirmed,
		Timeout:        10 * time.Second,
		PollInterval:   10 * time.Millisecond,
		InitialTimeout: 300 * time.Millisecond,
	}
	started := time.Now()
	// Found valid at processed in slot 500, then expired at processed and in the
	// finalized bank at slot 610, and the history read 150 slots after the valid
	// read still finds no status.
	rpc := withoutStatus(
		[]answer{valid(500, true), valid(649, false)}, []answer{valid(610, false)}, 650)
	landing, reads := confirmAgainst(t, "legacy_valid", rpc, options)
	if want := (Landing{Kind: LandingBlockhashExpired}); !reflect.DeepEqual(landing, want) {
		t.Errorf("landing = %+v, want %+v", landing, want)
	}
	if elapsed := time.Since(started); elapsed < options.InitialTimeout {
		t.Errorf("read for %v, shorter than the initial timeout %v", elapsed, options.InitialTimeout)
	}
	if got := [3]int{count(reads, "processed"), count(reads, "finalized"), count(reads, "history")}; got != [3]int{2, 1, 1} {
		t.Errorf("processed, finalized and history reads = %v, want [2 1 1]: %v", got, reads)
	}
	tail := []string{"status", "processed", "status", "processed", "finalized", "history"}
	if len(reads) < len(tail) || !slices.Equal(reads[len(reads)-len(tail):], tail) {
		t.Errorf("reads = %v, want them to end with %v", reads, tail)
	}
}

func TestAStatusReadMoreThan150SlotsAfterTheValidReadIsNotReportedExpired(t *testing.T) {
	// A transaction that landed just after slot 500 may have left the status
	// cache by slot 651.
	options := shortConfirm
	options.Timeout, options.PollInterval = 2*time.Second, 20*time.Millisecond
	rpc := withoutStatus([]answer{valid(500, true), valid(651, false)}, []answer{valid(610, false)}, 651)
	landing, reads := confirmAgainst(t, "legacy_valid", rpc, options)
	if want := (Landing{Kind: LandingTimedOut}); !reflect.DeepEqual(landing, want) {
		t.Errorf("landing = %+v, want %+v", landing, want)
	}
	if count(reads, "history") < 2 {
		t.Errorf("reads = %v, want the history read made again", reads)
	}
}

// confirmWithValidReadAt500 reads a landing from an RPC that finds the
// blockhash valid at processed in the bank at slot 500 once, then expired in
// the finalized bank at slots[0], and answers the status reads from then on,
// the history reads among them, from the bank at slots[1].
func confirmWithValidReadAt500(t *testing.T, finalizedAt, statusAt uint64) Landing {
	t.Helper()
	options := shortConfirm
	options.Timeout, options.PollInterval = time.Second, 20*time.Millisecond
	rpc := withoutStatus(
		[]answer{valid(500, true), valid(statusAt, false)}, []answer{valid(finalizedAt, false)}, statusAt)
	landing, reads := confirmAgainst(t, "legacy_valid", rpc, options)
	if count(reads, "finalized") < 2 {
		t.Errorf("reads = %v, want the finalized read made again", reads)
	}
	return landing
}

func TestAnExpiredReadFromABankOlderThanTheValidReadIsNotReportedExpired(t *testing.T) {
	// A finalized bank behind the one that found the blockhash valid may not
	// know it yet.
	if landing := confirmWithValidReadAt500(t, 499, 500); landing.Kind != LandingTimedOut {
		t.Errorf("landing = %+v, want a timeout", landing)
	}
}

func TestAStatusReadFromABankOlderThanTheExpiredReadIsNotReportedExpired(t *testing.T) {
	// A landing in slot 600 is not in the bank at slot 599.
	if landing := confirmWithValidReadAt500(t, 600, 599); landing.Kind != LandingTimedOut {
		t.Errorf("landing = %+v, want a timeout", landing)
	}
}

func TestAStatusReadFromABankOlderThanTheValidReadIsNotReportedExpired(t *testing.T) {
	// A landing in slot 500 is not in the bank at slot 499.
	if landing := confirmWithValidReadAt500(t, 500, 499); landing.Kind != LandingTimedOut {
		t.Errorf("landing = %+v, want a timeout", landing)
	}
}

func TestATransactionSeenOnceIsNeverReportedExpired(t *testing.T) {
	// Seen at processed in slot 501, on a branch the RPC node later left.
	rpc := withoutStatus([]answer{valid(500, true), valid(502, false)}, []answer{valid(502, false)}, 502)
	rpc.statuses = []answer{{500, nil}, {501, seen(501, "processed", "null")}, {502, nil}}
	landing, reads := confirmAgainst(t, "legacy_valid", rpc, severalReads)
	if want := (Landing{Kind: LandingTimedOut, SeenInSlot: slotPointer(501)}); !reflect.DeepEqual(landing, want) {
		t.Errorf("landing = %+v, want %+v", landing, want)
	}
	// Status reads went on after the one that saw it.
	if count(reads, "status") < 3 {
		t.Errorf("reads = %v, want status reads after the one that saw it", reads)
	}
}

func TestABlockhashExpiredOnlyAtProcessedIsNotReportedExpired(t *testing.T) {
	// The processed bank may sit on a branch that the cluster abandons; the
	// finalized bank at slot 610 still finds the blockhash valid.
	rpc := withoutStatus([]answer{valid(500, true), valid(640, false)}, []answer{valid(610, true)}, 650)
	landing, reads := confirmAgainst(t, "legacy_valid", rpc, severalReads)
	if want := (Landing{Kind: LandingTimedOut}); !reflect.DeepEqual(landing, want) {
		t.Errorf("landing = %+v, want %+v", landing, want)
	}
	if count(reads, "finalized") == 0 || count(reads, "history") != 0 {
		t.Errorf("reads = %v, want finalized reads and no history read", reads)
	}
}

func TestALandingFoundOnlyInTransactionHistoryIsReportedLanded(t *testing.T) {
	// The status reads without history miss a transaction rooted in slot 600;
	// the history read finds it.
	rpc := withoutStatus([]answer{valid(500, true), valid(640, false)}, []answer{valid(610, false)}, 650)
	rpc.history = []answer{{650, seen(600, "finalized", "null")}}
	options := severalReads
	options.Timeout = 10 * time.Second
	landing, _ := confirmAgainst(t, "legacy_valid", rpc, options)
	if want := (Landing{Kind: LandingLanded, Slot: 600, Commitment: CommitmentFinalized}); !reflect.DeepEqual(landing, want) {
		t.Errorf("landing = %+v, want %+v", landing, want)
	}
}

// solanaAnswering is a Solana client whose RPC answers every request with
// reply, a JSON object holding "result" or "error".
func solanaAnswering(t *testing.T, reply string) *erpc.SolanaClient {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body rpcCall
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(body.ID) + `,` + reply[1:]))
	}))
	t.Cleanup(server.Close)
	client, err := erpc.NewClient(erpc.Config{SolanaRPC: &erpc.RPCEndpointConfig{HTTPURL: server.URL}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client.Solana
}

func confirmErrorOf(t *testing.T, err error) *ConfirmError {
	t.Helper()
	var confirmError *ConfirmError
	if !errors.As(err, &confirmError) {
		t.Fatalf("error %v is not a *ConfirmError", err)
	}
	return confirmError
}

func TestAnRPCErrorEndsTheReadWithTheRootError(t *testing.T) {
	solana := solanaAnswering(t, `{"error":{"code":-32005,"message":"node is unhealthy"}}`)
	_, err := Confirm(t.Context(), solana, receiptFor(t, "legacy_valid"), shortConfirm)
	confirmError := confirmErrorOf(t, err)
	var rootError *erpc.Error
	if confirmError.Kind != ConfirmRPC || !errors.As(err, &rootError) {
		t.Errorf("error = %#v, want ConfirmRPC wrapping the root *erpc.Error", confirmError)
	}
}

func TestAStatusOfAnUnknownShapeEndsTheReadAsUnexpected(t *testing.T) {
	solana := solanaAnswering(t, `{"result":{"context":{"slot":500},"value":[{"slot":410,"confirmationStatus":"sealed"}]}}`)
	_, err := Confirm(t.Context(), solana, receiptFor(t, "legacy_valid"), shortConfirm)
	if confirmError := confirmErrorOf(t, err); confirmError.Kind != ConfirmUnexpectedResponse || confirmError.Method != "getSignatureStatuses" {
		t.Errorf("error = %#v, want ConfirmUnexpectedResponse for getSignatureStatuses", confirmError)
	}
}

func TestAnEndedContextEndsTheReadWithTheContextError(t *testing.T) {
	solana := solanaAnswering(t, `{"result":{"context":{"slot":500},"value":[null]}}`)
	ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer cancel()
	options := shortConfirm
	options.Timeout, options.InitialTimeout = time.Minute, time.Hour
	_, err := Confirm(ctx, solana, receiptFor(t, "legacy_valid"), options)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("error = %v, want the context's deadline error", err)
	}
}

func TestACommitmentOutsideTheLevelsIsRefusedBeforeAnyRead(t *testing.T) {
	solana, reads := withoutStatus(nil, nil, 500).serve(t)
	options := shortConfirm
	options.Commitment = Commitment(9)
	_, err := Confirm(t.Context(), solana, receiptFor(t, "legacy_valid"), options)
	if confirmError := confirmErrorOf(t, err); confirmError.Kind != ConfirmInvalidOption || confirmError.Option != "Commitment" {
		t.Errorf("error = %#v, want ConfirmInvalidOption naming Commitment", confirmError)
	}
	if made := reads(); len(made) != 0 {
		t.Errorf("reads = %v, want none", made)
	}
}
