package erpc

import (
	"context"
	"slices"
	"testing"
	"time"
)

const busy = `"error":{"code":-32000,"message":"busy"}`

// started is what a call to subscribe returned.
type started struct {
	subscription *Subscription
	err          error
}

// begin starts a subscription in the background. The node has the request when begin
// returns, and answers it when the test calls answer.
func (n *subscriptionNode) begin(ctx context.Context, client *Client, name string) (result <-chan started, answer func()) {
	held, returned := n.hold(name+"Subscribe"), make(chan started, 1)
	go func() {
		subscription, err := client.Solana.Subscriptions.RawSubscribe(ctx, name+"Subscribe", []any{}, name+"Unsubscribe")
		returned <- started{subscription, err}
	}()
	return returned, <-held
}

// giveUp starts a subscription to slots, and cancels it when the node has the request.
func (n *subscriptionNode) giveUp(t *testing.T, ctx context.Context, client *Client) (answer func()) {
	t.Helper()
	short, cancel := context.WithCancel(ctx)
	result, answer := n.begin(short, client, "slot")
	cancel()
	if err := (<-result).err; err != context.Canceled {
		t.Fatalf("error = %v", err)
	}
	return answer
}

// settle waits until the client has seen what the node sent, and until the node has the
// requests to end what the program gave up. While another subscription waits for its ID,
// there are none.
func (n *subscriptionNode) settle(t *testing.T, ctx context.Context, client *Client) {
	t.Helper()
	transport := client.Solana.Subscriptions.transport
	due := func() int {
		transport.mu.Lock()
		defer transport.mu.Unlock()
		if transport.starting > 0 {
			return 0
		}
		return len(transport.abandoned)
	}
	for range 2 {
		if err := client.Solana.Subscriptions.Raw(ctx, "getHealth", []any{}, new(any)); err != nil {
			t.Fatal(err)
		}
		for end := time.Now().Add(5 * time.Second); due() > 0; {
			if time.Now().After(end) {
				t.Fatalf("the client does not end %d subscriptions", due())
			}
		}
	}
}

// expectRequests compares the requests that the node got about subscriptions.
func (n *subscriptionNode) expectRequests(t *testing.T, ctx context.Context, client *Client, want ...string) {
	t.Helper()
	n.settle(t, ctx, client)
	requests, _ := n.received()
	requests = slices.DeleteFunc(requests, func(request string) bool { return request == "getHealth []" })
	if !slices.Equal(requests, want) {
		t.Errorf("requests = %q, want %q", requests, want)
	}
}

func TestASubscriptionThatTheProgramGaveUpEndsOnTheNode(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	answer := node.giveUp(t, ctx, client)
	answer()
	node.expectRequests(t, ctx, client, "slotSubscribe []", "slotUnsubscribe [1]")

	next := slotSubscription(t, ctx, client)
	node.send(1, "7")
	expectNotification(t, ctx, next, 7)
}

// answered ends when the client has the ID of its first subscription.
type answered struct {
	context.Context
	transport *webSocketTransport
}

func (answered) Err() error { return context.Canceled }

func (c answered) Done() <-chan struct{} {
	for feeds := 0; feeds == 0 && c.Context.Err() == nil; {
		c.transport.mu.Lock()
		feeds = len(c.transport.feeds)
		c.transport.mu.Unlock()
	}
	done := make(chan struct{})
	close(done)
	return done
}

func TestASubscriptionWhoseIDArrivesWithTheCancelEndsOnTheNode(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	node.settle(t, ctx, client) // It connects.
	var want []string
	for failed := false; !failed; {
		subscription, err := client.Solana.Subscriptions.SlotSubscribe(answered{ctx, client.Solana.Subscriptions.transport})
		if failed = err != nil; !failed { // The call returns the one or the other.
			if ok, err := subscription.Unsubscribe(ctx); !ok || err != nil {
				t.Fatalf("Unsubscribe = %v, %v", ok, err)
			}
		} else if err != context.Canceled {
			t.Fatalf("error = %v", err)
		}
		want = append(want, "slotSubscribe []", "slotUnsubscribe [2]")
	}
	node.expectRequests(t, ctx, client, want...)
}

func TestARetryGoesOnAfterTheAnswerToTheFirstTry(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	answer := node.giveUp(t, ctx, client)
	result, answerRetry := node.begin(ctx, client, "slot")
	answer()
	node.expectRequests(t, ctx, client, "slotSubscribe []", "slotSubscribe []")
	answerRetry()
	retry := <-result
	if retry.err != nil {
		t.Fatal(retry.err)
	}
	node.expectRequests(t, ctx, client, "slotSubscribe []", "slotSubscribe []")
	node.send(1, "7")
	expectNotification(t, ctx, retry.subscription, 7)
}

func TestASubscriptionThatTheProgramGaveUpEndsWhenNoOtherOneWaits(t *testing.T) {
	for name, test := range map[string]struct {
		answer string
		giveUp bool
	}{
		"an ID": {}, "an error": {answer: busy}, "no answer": {giveUp: true},
	} {
		t.Run(name, func(t *testing.T) {
			node := newSubscriptionNode(t)
			node.answers = map[string]string{"rootSubscribe": test.answer}
			client, ctx := node.client(t)
			answer := node.giveUp(t, ctx, client)
			short, cancel := context.WithCancel(ctx)
			defer cancel()
			result, answerOther := node.begin(short, client, "root")
			answer()
			node.expectRequests(t, ctx, client, "slotSubscribe []", "rootSubscribe []")
			if test.giveUp {
				cancel()
			} else {
				answerOther()
			}
			<-result
			node.expectRequests(t, ctx, client, "slotSubscribe []", "rootSubscribe []", "slotUnsubscribe [1]")
		})
	}
}

func TestAnEqualSubscriptionGoesOnWhenTheProgramGivesOneUp(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	subscription := slotSubscription(t, ctx, client)
	answer := node.giveUp(t, ctx, client)
	answer()
	node.expectRequests(t, ctx, client, "slotSubscribe []", "slotSubscribe []")
	node.send(1, "7")
	expectNotification(t, ctx, subscription, 7)
}

func TestAnIDThatEndedWithAnEqualSubscriptionIsNotEndedAgain(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	subscription := slotSubscription(t, ctx, client)
	answer := node.giveUp(t, ctx, client)
	result, answerOther := node.begin(ctx, client, "root") // While it waits, the client only notes the ID.
	answer()
	if ok, err := subscription.Unsubscribe(ctx); !ok || err != nil {
		t.Fatalf("Unsubscribe = %v, %v", ok, err)
	}
	answerOther()
	<-result
	node.expectRequests(t, ctx, client, "slotSubscribe []", "slotSubscribe []", "rootSubscribe []", "slotUnsubscribe [1]")
}

func TestAnAnswerWithoutAnIDLeavesNothingToEnd(t *testing.T) {
	node := newSubscriptionNode(t)
	node.answers = map[string]string{"slotSubscribe": `"other":1`}
	client, ctx := node.client(t)
	_, err := client.Solana.Subscriptions.SlotSubscribe(ctx)
	if failure := failureOf(t, err); failure.Kind != ErrorInvalidResponse {
		t.Errorf("error = %v", err)
	}
	answer := node.giveUp(t, ctx, client)
	answer()
	node.expectRequests(t, ctx, client, "slotSubscribe []", "slotSubscribe []")
}

func TestTheNextConnectionEndsNothingOfTheOneBefore(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	answer := node.giveUp(t, ctx, client)
	result, _ := node.begin(ctx, client, "root") // While it waits, the client only notes the ID.
	answer()
	node.expectRequests(t, ctx, client, "slotSubscribe []", "rootSubscribe []")
	node.drop()
	if err := (<-result).err; failureOf(t, err).Kind != ErrorTransport {
		t.Errorf("error = %v", err)
	}
	node.awaitDisconnect(client)

	node.mu.Lock()
	node.answers = map[string]string{"rootSubscribe": busy}
	node.mu.Unlock()
	if _, err := client.Solana.Subscriptions.RootSubscribe(ctx); failureOf(t, err).Kind != ErrorRPC {
		t.Errorf("error = %v", err)
	}
	node.expectRequests(t, ctx, client, "slotSubscribe []", "rootSubscribe []", "rootSubscribe []")
}

func TestTheClientReadsAndRetriesWhileARequestCannotBeWritten(t *testing.T) {
	node := newSubscriptionNode(t)
	client, ctx := node.client(t)
	transport := client.Solana.Subscriptions.transport
	other, err := client.Solana.Subscriptions.RootSubscribe(ctx)
	if err != nil {
		t.Fatal(err)
	}
	answer := node.giveUp(t, ctx, client)
	transport.writeMu.Lock() // as such a request does
	answer()
	node.send(1, "7")
	short, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	expectNotification(t, short, other, 7)

	// The retry waits for its ID from here on, but the node does not have its request.
	result := make(chan started, 1)
	go func() {
		subscription, err := client.Solana.Subscriptions.SlotSubscribe(ctx)
		result <- started{subscription, err}
	}()
	node.awaitRequests(client, 1)
	transport.writeMu.Unlock()
	retry := <-result
	if retry.err != nil {
		t.Fatal(retry.err)
	}
	node.expectRequests(t, ctx, client, "rootSubscribe []", "slotSubscribe []", "slotSubscribe []")
	node.send(2, "8")
	expectNotification(t, ctx, retry.subscription, 8)
}
