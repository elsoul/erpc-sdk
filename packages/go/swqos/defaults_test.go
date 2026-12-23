package swqos

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	erpc "github.com/elsoul/erpc-sdk/packages/go"
)

// The record of the public API does not show what a zero field of Config or of
// ConfirmOptions stands for.

func TestAConfigWithoutTimeoutsUsesTheDocumentedOnes(t *testing.T) {
	config := configFor(newIdentity(t), entryAt{Frankfurt, startEntry(t, entryOptions{})})
	config.ConnectTimeout = 0
	client := connectTo(t, config)
	if client.connectTimeout != 5*time.Second || client.sendTimeout != 2*time.Second {
		t.Errorf("connect timeout = %v, send timeout = %v, want 5s and 2s", client.connectTimeout, client.sendTimeout)
	}
}

func TestConfirmWithoutOptionsReadsEvery400MillisecondsFor90Seconds(t *testing.T) {
	status, blockhash := confirmReadTimes(t, ConfirmOptions{})
	if len(status) != 225 || status[1] != 400*time.Millisecond || status[224] != 89600*time.Millisecond {
		t.Errorf("%d status reads, the last at %v, want 225 and 1m29.6s", len(status), status[len(status)-1])
	}
	if blockhash[0] != 5200*time.Millisecond {
		t.Errorf("the first blockhash read is at %v, want 5.2s", blockhash[0])
	}
}

func TestConfirmReadsTheBlockhashFrom5SecondsOn(t *testing.T) {
	for interval, want := range map[time.Duration]time.Duration{
		5000 * time.Millisecond: 5000 * time.Millisecond,
		4999 * time.Millisecond: 9998 * time.Millisecond,
	} {
		if _, blockhash := confirmReadTimes(t, ConfirmOptions{PollInterval: interval}); blockhash[0] != want {
			t.Errorf("with a poll interval of %v the first blockhash read is at %v, want %v", interval, blockhash[0], want)
		}
	}
}

// confirmReadTimes reads the landing of a transaction that no RPC node has
// seen and whose blockhash stays valid, on a clock that jumps to the next read,
// and returns when each read was made.
func confirmReadTimes(t *testing.T, options ConfirmOptions) (status, blockhash []time.Duration) {
	t.Helper()
	synctest.Test(t, func(t *testing.T) {
		started := time.Now()
		answers := roundTrip(func(request *http.Request) (*http.Response, error) {
			var call rpcCall
			if err := json.NewDecoder(request.Body).Decode(&call); err != nil {
				return nil, err
			}
			value := "true"
			if call.Method == "getSignatureStatuses" {
				value = "[null]"
				status = append(status, time.Since(started))
			} else {
				blockhash = append(blockhash, time.Since(started))
			}
			body := fmt.Sprintf(`{"jsonrpc":"2.0","id":%s,"result":{"context":{"slot":500},"value":%s}}`, call.ID, value)
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body)), Request: request}, nil
		})
		client, err := erpc.NewClient(erpc.Config{APIKey: "test-secret", HTTPClient: &http.Client{Transport: answers}})
		if err != nil {
			t.Fatal(err)
		}
		defer client.Close()
		landing, err := ConfirmQuery(t.Context(), client.Solana, LandingQuery{Signature: "Signature", RecentBlockhash: "Blockhash"}, options)
		if err != nil || landing.Kind != LandingTimedOut {
			t.Fatalf("landing = %+v, %v, want one that timed out", landing, err)
		}
	})
	return status, blockhash
}

type roundTrip func(*http.Request) (*http.Response, error)

func (answer roundTrip) RoundTrip(request *http.Request) (*http.Response, error) {
	return answer(request)
}
