package erpc

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

type solanaSubscriptionCase struct {
	CaseID      string `json:"caseId"`
	Subscribe   string `json:"subscribe"`
	Unsubscribe string `json:"unsubscribe"`
	Call        struct {
		Filter    any            `json:"filter"`
		Program   string         `json:"program"`
		Signature string         `json:"signature"`
		Options   map[string]any `json:"options"`
	} `json:"call"`
	Params        json.RawMessage   `json:"params"`
	Notifications []json.RawMessage `json:"notifications"`
	Delivered     int               `json:"delivered"`
	Ends          bool              `json:"ends"`
}

func solanaSubscriptionCases(t *testing.T) []solanaSubscriptionCase {
	t.Helper()
	var fixture struct {
		Cases []solanaSubscriptionCase `json:"cases"`
	}
	loadGoRegistryJSON(t, "fixtures/solana-subscription-cases.json", &fixture)
	return fixture.Cases
}

func (vector solanaSubscriptionCase) start(ctx context.Context, client *Client) (*Subscription, error) {
	var options []any
	if vector.Call.Options != nil {
		options = []any{vector.Call.Options}
	}
	subscriptions := client.Solana.Subscriptions
	switch vector.Subscribe {
	case "slotSubscribe":
		return subscriptions.SlotSubscribe(ctx)
	case "rootSubscribe":
		return subscriptions.RootSubscribe(ctx)
	case "logsSubscribe":
		return subscriptions.LogsSubscribe(ctx, vector.Call.Filter, options...)
	case "signatureSubscribe":
		return subscriptions.SignatureSubscribe(ctx, vector.Call.Signature, options...)
	case "programSubscribe":
		return subscriptions.ProgramSubscribe(ctx, vector.Call.Program, options...)
	}
	return nil, errors.New("no method for " + vector.Subscribe)
}

func TestNamedSolanaSubscriptionsFollowTheSharedCases(t *testing.T) {
	for _, vector := range solanaSubscriptionCases(t) {
		t.Run(vector.CaseID, func(t *testing.T) {
			node := newSubscriptionNode(t)
			client, ctx := node.client(t)
			subscription, err := vector.start(ctx, client)
			if err != nil {
				t.Fatal(err)
			}
			requests, _ := node.received()
			if method, params, _ := strings.Cut(requests[0], " "); method != vector.Subscribe || !sameJSON(t, []byte(params), vector.Params) {
				t.Errorf("sent %q, want %s %s", requests, vector.Subscribe, vector.Params)
			}
			for _, value := range vector.Notifications {
				node.send(1, string(value))
			}
			for i := range vector.Delivered {
				var value json.RawMessage
				if err := subscription.Next(ctx, &value); err != nil || !sameJSON(t, value, vector.Notifications[i]) {
					t.Errorf("notification %d = %s, %v", i, value, err)
				}
			}
			if vector.Ends {
				node.end(1)
				if err := subscription.Next(ctx, new(any)); !errors.Is(err, io.EOF) {
					t.Errorf("after the last notification: %v", err)
				}
				expectEnd(t, ctx, node, subscription)
				return
			}
			if ok, err := subscription.Unsubscribe(ctx); !ok || err != nil {
				t.Errorf("Unsubscribe = %v, %v", ok, err)
			}
			if requests, _ = node.received(); !slices.Equal(requests[1:], []string{vector.Unsubscribe + " [1]"}) {
				t.Errorf("sent %q to unsubscribe", requests[1:])
			}
		})
	}
}

func decodeCase[T any](t *testing.T, notification json.RawMessage) T {
	t.Helper()
	notifications := make(chan json.RawMessage, 1)
	notifications <- notification
	var value T
	if err := (&Subscription{notifications: notifications}).Next(context.Background(), &value); err != nil {
		t.Errorf("%s: %v", notification, err)
	}
	return value
}

func TestTheTypesOfNamedSolanaSubscriptionsKeepEveryValue(t *testing.T) {
	// Each type gives the JSON back that it was read from.
	types := map[string]func(json.RawMessage) any{
		"slotSubscribe":    func(raw json.RawMessage) any { return decodeCase[SolanaSlotNotification](t, raw) },
		"rootSubscribe":    func(raw json.RawMessage) any { return decodeCase[uint64](t, raw) },
		"logsSubscribe":    func(raw json.RawMessage) any { return decodeCase[SolanaContextResult[SolanaTransactionLogs]](t, raw) },
		"programSubscribe": func(raw json.RawMessage) any { return decodeCase[SolanaContextResult[SolanaKeyedAccount]](t, raw) },
	}
	cases := solanaSubscriptionCases(t)
	for _, vector := range cases {
		read := types[vector.Subscribe]
		for _, notification := range vector.Notifications {
			if read == nil {
				continue
			}
			value := read(notification)
			if written, err := json.Marshal(value); err != nil || !sameJSON(t, written, notification) {
				t.Errorf("%s: %+v from %s", vector.CaseID, value, notification)
			}
		}
	}
	find := func(caseID string) []json.RawMessage {
		index := slices.IndexFunc(cases, func(vector solanaSubscriptionCase) bool { return vector.CaseID == caseID })
		return cases[index].Notifications
	}
	account := decodeCase[SolanaContextResult[SolanaKeyedAccount]](t, find("accounts-of-a-program")[0]).Value.Account
	if account.RentEpoch != math.MaxUint64 || account.Lamports != 2039280 || account.Space != 165 {
		t.Errorf("account = %+v", account)
	}
	logs := decodeCase[SolanaContextResult[SolanaTransactionLogs]](t, find("logs-of-every-transaction")[0])
	if logs.Context.Slot != 388000001 || logs.Value.Err != nil || len(logs.Value.Logs) != 2 {
		t.Errorf("logs = %+v", logs)
	}

	received := find("signature-is-received-first")
	reported := decodeCase[SolanaContextResult[SolanaSignatureResult]](t, received[0])
	failed := decodeCase[SolanaContextResult[SolanaSignatureResult]](t, received[1])
	succeeded := decodeCase[SolanaContextResult[SolanaSignatureResult]](t, find("signature-ends-after-its-result")[0])
	want := map[string]any{"InstructionError": []any{0.0, "ProgramFailedToComplete"}}
	if !reported.Value.Received || reported.Value.Err != nil ||
		failed.Value.Received || !reflect.DeepEqual(failed.Value.Err, want) || failed.Context.Slot != 388000003 ||
		succeeded.Value != (SolanaSignatureResult{}) {
		t.Errorf("signature = %+v, %+v, %+v", reported, failed, succeeded)
	}
}

func TestASignatureResultIsNotReadFromAnythingElse(t *testing.T) {
	for _, value := range []string{`null`, `{}`, `"processed"`, `7`, `[]`, `{"error":null}`} {
		notification := json.RawMessage(`{"context":{"slot":1},"value":` + value + `}`)
		var result SolanaContextResult[SolanaSignatureResult]
		if err := json.Unmarshal(notification, &result); err == nil {
			t.Errorf("%s was read as %+v", value, result.Value)
		}
		if isSignatureResult(notification) {
			t.Errorf("%s ends the subscription", value)
		}
	}
	// A value that is used again does not keep the last result.
	result := SolanaSignatureResult{Err: "failed"}
	if err := json.Unmarshal([]byte(`"receivedSignature"`), &result); err != nil || result != (SolanaSignatureResult{Received: true}) {
		t.Errorf("result = %+v, %v", result, err)
	}
	if err := json.Unmarshal([]byte(`{"err":null}`), &result); err != nil || result != (SolanaSignatureResult{}) {
		t.Errorf("result = %+v, %v", result, err)
	}
}

const (
	receivedSignature = `{"context":{"slot":1},"value":"receivedSignature"}`
	signatureResult   = `{"context":{"slot":2},"value":{"err":null}}`
)

func TestNextTellsANormalEndFromALostConnection(t *testing.T) {
	type subject struct {
		node         *subscriptionNode
		client       *Client
		subscription *Subscription
	}
	ends := []struct {
		name   string
		normal bool
		last   int // notifications that come with the end
		end    func(context.Context, subject)
	}{
		{"Unsubscribe", true, 0, func(ctx context.Context, s subject) {
			if ok, err := s.subscription.Unsubscribe(ctx); !ok || err != nil {
				t.Errorf("Unsubscribe = %v, %v", ok, err)
			}
		}},
		{"Close", true, 0, func(_ context.Context, s subject) { _ = s.client.Close() }},
		{"last notification", true, 1, func(_ context.Context, s subject) { s.node.send(1, signatureResult) }},
		{"lost connection", false, 0, func(_ context.Context, s subject) { s.node.drop() }},
	}
	for _, test := range ends {
		check := func(t *testing.T, err error) {
			t.Helper()
			failure, ok := err.(*Error)
			if !ok || failure.Kind != ErrorTransport || failure.Error() != "erpc: ERPC WebSocket notification stream closed" || errors.Is(err, io.EOF) != test.normal {
				t.Errorf("the end = %#v, io.EOF: %v", err, errors.Is(err, io.EOF))
			}
		}
		start := func(t *testing.T) (subject, context.Context) {
			t.Helper()
			node := newSubscriptionNode(t)
			client, ctx := node.client(t)
			subscription, err := client.Solana.Subscriptions.SignatureSubscribe(ctx, "signature")
			if err != nil {
				t.Fatal(err)
			}
			return subject{node, client, subscription}, ctx
		}
		t.Run(test.name+", Next waits", func(t *testing.T) {
			s, ctx := start(t)
			end := make(chan error, 1)
			go func() {
				for range test.last {
					_ = s.subscription.Next(ctx, new(any))
				}
				end <- s.subscription.Next(ctx, new(any))
			}()
			time.Sleep(20 * time.Millisecond)
			test.end(ctx, s)
			check(t, <-end)
		})
		t.Run(test.name+", notifications wait", func(t *testing.T) {
			s, ctx := start(t)
			s.node.send(1, receivedSignature, receivedSignature)
			for len(s.subscription.notifications) < 2 && ctx.Err() == nil {
				time.Sleep(time.Millisecond)
			}
			test.end(ctx, s)
			for range 2 + test.last {
				if err := s.subscription.Next(ctx, new(any)); err != nil {
					t.Errorf("a notification that arrived: %v", err)
				}
			}
			check(t, s.subscription.Next(ctx, new(any)))
			check(t, s.subscription.Next(ctx, new(any)))
			expectEnd(t, ctx, s.node, s.subscription)
			check(t, s.subscription.Next(ctx, new(any)))
		})
	}
}

func TestUnsubscribeAgreesWithTheNodeThatEndedFirst(t *testing.T) {
	const lost = "the connection is lost"
	for _, answer := range []string{`"error":{"code":-32602,"message":"Invalid subscription id."}`, `"result":false`, lost} {
		t.Run(answer, func(t *testing.T) {
			node := newSubscriptionNode(t)
			node.answers = map[string]string{"signatureUnsubscribe": answer}
			node.before = func(method string) {
				if method == "signatureUnsubscribe" { // The result was on its way.
					node.notify(1, signatureResult)
					if answer == lost {
						_ = node.connections[0].Close()
					}
				}
			}
			client, ctx := node.client(t)
			first, err := client.Solana.Subscriptions.SignatureSubscribe(ctx, "signature")
			if err != nil {
				t.Fatal(err)
			}
			if ok, err := first.Unsubscribe(ctx); !ok || err != nil {
				t.Errorf("Unsubscribe = %v, %v", ok, err)
			}
			if err := first.Next(ctx, new(any)); err != nil {
				t.Errorf("the result: %v", err)
			}
			if err := first.Next(ctx, new(any)); !errors.Is(err, io.EOF) {
				t.Errorf("after the result: %v", err)
			}
		})
	}
}

func TestUnsubscribeSucceedsIfTheNodeEndedTheSubscriptionWithAnEqualOne(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	first := slotSubscription(t, ctx, client)
	ended, cancel := context.WithCancel(ctx)
	cancel()
	started, waiting := make(chan struct{}), 2
	node.mu.Lock()
	node.before = func(method string) {
		if method == "slotUnsubscribe" { // The first one waits until the client has sent the second one.
			<-started
			node.awaitRequests(client, waiting)
			waiting--
		} else if ok, err := first.Unsubscribe(ended); ok || err != context.Canceled {
			t.Errorf("Unsubscribe = %v, %v", ok, err)
		}
	}
	node.mu.Unlock()
	second := slotSubscription(t, ctx, client)
	close(started)
	for _, subscription := range []*Subscription{first, second} {
		if ok, err := subscription.Unsubscribe(ctx); !ok || err != nil {
			t.Errorf("Unsubscribe = %v, %v", ok, err)
		}
		if err := subscription.Next(ctx, new(any)); !errors.Is(err, io.EOF) {
			t.Errorf("after Unsubscribe: %v", err)
		}
	}
	want := []string{"slotSubscribe []", "slotSubscribe []", "slotUnsubscribe [1]", "slotUnsubscribe [1]"}
	if requests, _ := node.received(); !slices.Equal(requests, want) {
		t.Errorf("requests = %q", requests)
	}
}

func TestAConnectionLostAfterTheAnswerToUnsubscribeKeepsTheNormalEnd(t *testing.T) {
	node := newSubscriptionNode(t)
	node.before = func(method string) {
		if connection := node.connections[len(node.connections)-1]; method == "slotUnsubscribe" {
			go func() {
				node.mu.Lock() // after the answer
				defer node.mu.Unlock()
				_ = connection.Close()
			}()
		}
	}
	client, ctx := node.client(t)
	for range 200 {
		subscription, err := client.Solana.Subscriptions.SlotSubscribe(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if ok, err := subscription.Unsubscribe(ctx); !ok || err != nil {
			t.Fatalf("Unsubscribe = %v, %v", ok, err)
		}
		node.awaitDisconnect(client)
		if err := subscription.Next(ctx, new(any)); !errors.Is(err, io.EOF) {
			t.Fatalf("after Unsubscribe: %v", err)
		}
	}
}

func TestTheResultOfASignatureEndsEqualSubscriptions(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	var subscriptions []*Subscription
	for range 2 {
		subscription, err := client.Solana.Subscriptions.SignatureSubscribe(ctx, "signature")
		if err != nil {
			t.Fatal(err)
		}
		subscriptions = append(subscriptions, subscription)
	}
	node.send(1, signatureResult)
	for _, subscription := range subscriptions {
		if err := subscription.Next(ctx, new(any)); err != nil {
			t.Errorf("the result: %v", err)
		}
		if err := subscription.Next(ctx, new(any)); !errors.Is(err, io.EOF) {
			t.Errorf("after the result: %v", err)
		}
	}
}

func TestAnErrorMatchesOnlyItsOwnErrorOfTheStandardLibrary(t *testing.T) {
	for _, test := range []struct{ err, matches error }{
		{errSubscriptionEnded, io.EOF}, {errConnectCanceled, context.Canceled},
		{sdkError(ErrorTransport, connectMessage+timedOut), context.DeadlineExceeded},
		{newSubscriptionEnd(), nil}, {errConnectClosed, nil}, {sdkError(ErrorTransport, connectMessage), nil}, {(*Error)(nil), nil},
		{sdkError(ErrorRPC, "a text of the endpoint"+timedOut), nil},
	} {
		for _, target := range []error{io.EOF, io.ErrUnexpectedEOF, context.Canceled, context.DeadlineExceeded} {
			if errors.Is(test.err, target) != (target == test.matches) {
				t.Errorf("%#v matches %v: %v", test.err, target, errors.Is(test.err, target))
			}
		}
	}
}
