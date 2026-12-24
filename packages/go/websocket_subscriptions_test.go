package erpc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"testing"
)

func slotSubscription(t *testing.T, ctx context.Context, client *Client) *Subscription {
	t.Helper()
	subscription, err := client.Solana.Subscriptions.RawSubscribe(ctx, "slotSubscribe", []any{}, "slotUnsubscribe")
	if err != nil {
		t.Fatal(err)
	}
	return subscription
}

func expectNotification(t *testing.T, ctx context.Context, subscription *Subscription, want int) {
	t.Helper()
	var got int
	if err := subscription.Next(ctx, &got); err != nil || got != want {
		t.Errorf("notification = %d, %v, want %d", got, err, want)
	}
}

// expectEnd checks that a subscription has ended, and that Unsubscribe then agrees
// without a request.
func expectEnd(t *testing.T, ctx context.Context, node *subscriptionNode, subscription *Subscription) {
	t.Helper()
	if failure := failureOf(t, subscription.Next(ctx, new(any))); failure.Kind != ErrorTransport || failure.Error() != "erpc: ERPC WebSocket notification stream closed" {
		t.Errorf("the end = %#v", failure)
	}
	requests, connections := node.received()
	if ok, err := subscription.Unsubscribe(ctx); !ok || err != nil {
		t.Errorf("Unsubscribe after the end = %v, %v", ok, err)
	}
	if after, opened := node.received(); len(after) != len(requests) || opened != connections {
		t.Errorf("Unsubscribe after the end sent %q on %d new connections", after[len(requests):], opened-connections)
	}
}

func TestEqualSubscriptionsDoNotEndEachOther(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	first, second := slotSubscription(t, ctx, client), slotSubscription(t, ctx, client)
	if string(first.ID) != "1" || string(second.ID) != "1" {
		t.Fatalf("IDs = %s, %s", first.ID, second.ID)
	}
	node.send(1, "7")
	expectNotification(t, ctx, first, 7)
	expectNotification(t, ctx, second, 7)

	if ok, err := first.Unsubscribe(ctx); !ok || err != nil {
		t.Fatalf("Unsubscribe = %v, %v", ok, err)
	}
	expectEnd(t, ctx, node, first)
	if err := first.Next(ctx, new(any)); !errors.Is(err, io.EOF) {
		t.Errorf("after Unsubscribe: %v", err)
	}
	node.send(1, "8")
	expectNotification(t, ctx, second, 8)

	if ok, err := second.Unsubscribe(ctx); !ok || err != nil {
		t.Fatalf("Unsubscribe = %v, %v", ok, err)
	}
	expectEnd(t, ctx, node, second)
	if requests, _ := node.received(); !slices.Equal(requests, []string{"slotSubscribe []", "slotSubscribe []", "slotUnsubscribe [1]"}) {
		t.Errorf("requests = %q", requests)
	}
}

func TestASubscriptionThatTheNodeEndedWithAnEqualOneEnds(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	first := slotSubscription(t, ctx, client)
	// The node answers the second request when the client has asked to end the first one.
	arrived := make(chan struct{})
	node.mu.Lock()
	node.before = func(method string) {
		if method == "slotSubscribe" {
			close(arrived)
			node.awaitRequests(client, 2)
		}
	}
	node.mu.Unlock()
	unsubscribed := make(chan struct{})
	go func() {
		defer close(unsubscribed)
		<-arrived
		if ok, err := first.Unsubscribe(ctx); !ok || err != nil {
			t.Errorf("Unsubscribe = %v, %v", ok, err)
		}
	}()
	second := slotSubscription(t, ctx, client)
	<-unsubscribed
	expectEnd(t, ctx, node, second)
	expectEnd(t, ctx, node, first)
	if !errors.Is(first.Next(ctx, new(any)), io.EOF) || errors.Is(second.Next(ctx, new(any)), io.EOF) {
		t.Error("only the first one has a normal end")
	}
}

func TestACopyOfASubscriptionIsTheSameSubscription(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	first, second := slotSubscription(t, ctx, client), slotSubscription(t, ctx, client)
	copied := *first
	if ok, err := copied.Unsubscribe(ctx); !ok || err != nil {
		t.Fatalf("Unsubscribe = %v, %v", ok, err)
	}
	expectEnd(t, ctx, node, first)
	expectEnd(t, ctx, node, &copied)
	node.send(1, "7")
	expectNotification(t, ctx, second, 7)

	_, err := new(Subscription).Unsubscribe(ctx)
	if failure := failureOf(t, err); failure.Kind != ErrorInvalidResponse || failure.Error() != "erpc: invalid subscription id" {
		t.Errorf("without an ID: %#v", failure)
	}
}

func TestASubscriptionEndsWithItsConnection(t *testing.T) {
	for name, end := range map[string]func(*subscriptionNode, *Client){
		"lost":   func(node *subscriptionNode, _ *Client) { node.drop() },
		"closed": func(_ *subscriptionNode, client *Client) { _ = client.Close() },
	} {
		t.Run(name, func(t *testing.T) {
			node := newSubscriptionNode(t)
			client, ctx := node.client(t)
			first, second := slotSubscription(t, ctx, client), slotSubscription(t, ctx, client)
			end(node, client)
			expectEnd(t, ctx, node, first)
			expectEnd(t, ctx, node, second)

			// The next connection uses the ID again.
			normal := errors.Is(first.Next(ctx, new(any)), io.EOF)
			third, fourth := slotSubscription(t, ctx, client), slotSubscription(t, ctx, client)
			expectEnd(t, ctx, node, first)
			if errors.Is(first.Next(ctx, new(any)), io.EOF) != normal {
				t.Error("Unsubscribe after the end changed the error of Next")
			}
			node.send(1, "9")
			expectNotification(t, ctx, third, 9)
			expectNotification(t, ctx, fourth, 9)
			node.drop()
			expectEnd(t, ctx, node, third)
			if errors.Is(third.Next(ctx, new(any)), io.EOF) {
				t.Error("a lost connection is a normal end")
			}
		})
	}
}

func TestASubscriptionGoesOnIfTheNodeDoesNotEndIt(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	subscription := slotSubscription(t, ctx, client)
	for _, test := range [][2]string{
		{`"result":false`, "<nil>"},
		{`"error":{"code":-32000,"message":"busy"}`, "erpc: busy (RPC -32000)"},
	} {
		node.mu.Lock()
		node.answers = map[string]string{"slotUnsubscribe": test[0]}
		node.mu.Unlock()
		if ok, err := subscription.Unsubscribe(ctx); ok || fmt.Sprint(err) != test[1] {
			t.Errorf("%s: Unsubscribe = %v, %v", test[0], ok, err)
		}
		node.send(1, "7")
		expectNotification(t, ctx, subscription, 7)
	}

	node.mu.Lock()
	node.before = func(string) { _ = node.connections[0].Close() }
	node.mu.Unlock()
	if ok, err := subscription.Unsubscribe(ctx); ok || fmt.Sprint(err) != "erpc: ERPC WebSocket connection closed" {
		t.Errorf("connection lost: Unsubscribe = %v, %v", ok, err)
	}
	expectEnd(t, ctx, node, subscription)
}

func TestASubscriptionEndsAlsoIfItsConnectionEndsWithTheAnswer(t *testing.T) {
	node := newSubscriptionNode(t)
	node.before = func(string) {
		connection := node.connections[len(node.connections)-1]
		go func() {
			node.mu.Lock() // after the answer
			defer node.mu.Unlock()
			node.notify(1, "7")
			_ = connection.Close()
		}()
	}
	client, ctx := node.client(t)
	for range 200 {
		subscription := slotSubscription(t, ctx, client)
		expectNotification(t, ctx, subscription, 7)
		expectEnd(t, ctx, node, subscription)
	}
}

func TestASubscriptionGetsWhatArrivesAfterItsRequest(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	if err := client.Solana.Subscriptions.Raw(ctx, "getHealth", []any{}, new(any)); err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	node.before = func(string) {
		node.awaitRequests(client, 2)
		node.active[2] = true
		node.notify(1, "4") // for another ID
		node.notify(2, "5")
		node.before = func(string) {}
	}
	node.mu.Unlock()
	subscriptions := make(chan *Subscription)
	for range 2 {
		go func() {
			subscription, err := client.Solana.Subscriptions.RawSubscribe(ctx, "slotSubscribe", []any{}, "slotUnsubscribe")
			if err != nil {
				t.Error(err)
			}
			subscriptions <- subscription
		}()
	}
	first, second := <-subscriptions, <-subscriptions
	third := slotSubscription(t, ctx, client)
	node.send(2, "6")
	for _, subscription := range []*Subscription{first, second} {
		expectNotification(t, ctx, subscription, 5)
		expectNotification(t, ctx, subscription, 6)
	}
	expectNotification(t, ctx, third, 6)
}

func TestASubscriptionGetsWhatAnEqualOneGetsBeforeItsAnswer(t *testing.T) {
	for method, test := range map[string]struct {
		value string
		count int
	}{
		"signatureSubscribe": {signatureResult, 1}, // The first result ends the subscription.
		"accountSubscribe":   {`{"context":{"slot":2},"value":null}`, 2},
	} {
		t.Run(method, func(t *testing.T) {
			node := newSubscriptionNode(t)
			client, ctx := node.client(t)
			subscribe := client.Solana.Subscriptions.AccountSubscribe
			if method == "signatureSubscribe" {
				subscribe = client.Solana.Subscriptions.SignatureSubscribe
			}
			first, err := subscribe(ctx, "address")
			if err != nil {
				t.Fatal(err)
			}
			node.mu.Lock()
			node.before = func(string) { node.notify(1, test.value, test.value) }
			node.mu.Unlock()
			second, err := subscribe(ctx, "address")
			if err != nil {
				t.Fatal(err)
			}
			if method == "accountSubscribe" {
				_ = client.Close()
			}
			for name, subscription := range map[string]*Subscription{"first": first, "second": second} {
				var got json.RawMessage
				for range test.count {
					if err := subscription.Next(ctx, &got); err != nil || string(got) != test.value {
						t.Errorf("%s: Next = %s, %v", name, got, err)
					}
				}
				if err := subscription.Next(ctx, &got); !errors.Is(err, io.EOF) {
					t.Errorf("%s: after it: %s, %v", name, got, err)
				}
			}
		})
	}
}

func TestASubscriptionGetsNothingFromBeforeItsRequest(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	// The caller gives up a request, and the node starts the subscription all the same.
	short, giveUp := context.WithCancel(ctx)
	returned := make(chan struct{})
	node.before = func(string) {
		giveUp()
		<-returned
		node.before = func(string) { node.notify(1, "5") }
	}
	if _, err := client.Solana.Subscriptions.RawSubscribe(short, "slotSubscribe", []any{}, "slotUnsubscribe"); err != context.Canceled {
		t.Fatalf("error = %v", err)
	}
	close(returned)
	// Its notifications arrive while nothing waits for an ID, and while another one does.
	if err := client.Solana.Subscriptions.Raw(ctx, "getHealth", []any{}, new(any)); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Solana.Subscriptions.RawSubscribe(ctx, "rootSubscribe", []any{}, "rootUnsubscribe"); err != nil {
		t.Fatal(err)
	}
	node.mu.Lock()
	node.before = func(string) {}
	node.mu.Unlock()
	subscription := slotSubscription(t, ctx, client)
	node.send(1, "6")
	expectNotification(t, ctx, subscription, 6)
}

func TestASubscriptionThatIsNotReadDoesNotStopTheConnection(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	subscription := slotSubscription(t, ctx, client)
	for i := range subscriptionBuffer + 10 {
		node.send(1, strconv.Itoa(i))
	}
	if err := client.Solana.Subscriptions.Raw(ctx, "rootSubscribe", []any{}, new(int)); err != nil {
		t.Fatal(err)
	}
	for i := range subscriptionBuffer {
		expectNotification(t, ctx, subscription, i)
	}
	node.send(1, "-1")
	expectNotification(t, ctx, subscription, -1)
}

func TestASubscriptionThatFailedTakesNoNotifications(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	transport := client.Solana.Subscriptions.transport
	expectNothing := func(err error) {
		t.Helper()
		transport.mu.Lock()
		defer transport.mu.Unlock()
		active := len(transport.feeds) + transport.starting
		for _, pending := range transport.pending {
			if pending.undo == "" { // The others wait for the ID that is to end.
				active++
			}
		}
		if active != 0 {
			t.Errorf("%d subscriptions stay after %v", active, err)
		}
	}
	ended := slotSubscription(t, ctx, client)
	transport.end(ended.feed)
	transport.end(ended.feed) // The call can fail after the connection has ended the subscription.
	expectNothing(nil)
	failed := 0
	for range 500 {
		short, cancel := context.WithCancel(ctx)
		node.mu.Lock()
		node.before = func(string) { go cancel() }
		node.mu.Unlock()
		subscription, err := client.Solana.Subscriptions.RawSubscribe(short, "slotSubscribe", []any{}, "slotUnsubscribe")
		if err != nil {
			failed++
		} else {
			transport.end(subscription.feed)
		}
		cancel()
		expectNothing(err)
	}
	t.Logf("%d of 500 failed", failed)
	node.settle(t, ctx, client)
	node.mu.Lock()
	if node.active[node.ids["slotSubscribe []"]] {
		t.Error("the subscription stays on the node")
	}
	node.mu.Unlock()

	expectNotSent := func(err error) {
		t.Helper()
		if failureOf(t, err).Error() != "erpc: unable to send ERPC WebSocket request" {
			t.Errorf("error = %v", err)
		}
		expectNothing(err)
	}
	notJSON := func() {}
	_, err := client.Solana.Subscriptions.RawSubscribe(ctx, "slotSubscribe", []any{notJSON}, "slotUnsubscribe")
	expectNotSent(err)
	// The connection is gone when the request would start to wait for its answer.
	_ = client.Close()
	expectNotSent(transport.send(ctx, "slotUnsubscribe", []any{1}, new(any), wsPending{ends: &subscriptionFeed{}}))
}
