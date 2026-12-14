package swqos

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

// connectionsSpent is the number of connection attempts counted against the
// identity's budget in the last minute.
func connectionsSpent(identity *Identity) int {
	public := identity.PublicKeyBytes()
	connectionLedger.Lock()
	defer connectionLedger.Unlock()
	return len(connectionLedger.attempts[public])
}

// waitUntilAllClosed waits until the client sees every connection closed.
func waitUntilAllClosed(t *testing.T, client *Client) {
	t.Helper()
	allClosed := func() bool {
		for _, info := range client.Connections() {
			if info.Open {
				return false
			}
		}
		return true
	}
	if !waitUntil(2*time.Second, allClosed) {
		t.Fatal("the connections did not close")
	}
}

func TestADroppedConnectionIsReopenedWithinTheIdentityBudget(t *testing.T) {
	entry := startEntry(t, entryOptions{})
	identity := newIdentity(t)
	client := connectTo(t, configFor(identity, entryAt{London, entry}))

	entry.closeAllConnections(t, 1)
	waitUntilAllClosed(t, client)
	if _, err := client.Send(t.Context(), checkVector(t, "legacy_valid")); err != nil {
		t.Fatal(err)
	}
	if !waitUntil(2*time.Second, func() bool { return len(entry.receivedStreams()) == 1 }) {
		t.Fatal("the entry received no stream")
	}
	if got := entry.connectionCount(); got != 2 {
		t.Errorf("the entry saw %d connections, want 2", got)
	}
	// The re-opened connection is a full handshake: the entry checks the
	// client certificate again.
	if got := entry.certificateChecks.Load(); got != 2 {
		t.Errorf("the entry checked a client certificate %d times, want 2", got)
	}
	if got := connectionsSpent(identity); got != 2 {
		t.Errorf("the identity spent %d connections, want 2 (connect and the re-open)", got)
	}
}

func TestAClosedRegionIsNotReopenedWhileALaterOneIsOpen(t *testing.T) {
	closed := startEntry(t, entryOptions{})
	open := startEntry(t, entryOptions{})
	identity := newIdentity(t)
	client := connectTo(t, configFor(identity, entryAt{Frankfurt, closed}, entryAt{Amsterdam, open}))

	closed.closeAllConnections(t, 1)
	if !waitUntil(2*time.Second, func() bool { return !client.Connections()[0].Open }) {
		t.Fatal("the first connection did not close")
	}
	receipt, err := client.Send(t.Context(), checkVector(t, "legacy_valid"))
	if err != nil {
		t.Fatal(err)
	}
	if receipt.Region() != Amsterdam {
		t.Errorf("sent through %s, want amsterdam", receipt.Region())
	}
	if got := closed.connectionCount(); got != 1 {
		t.Errorf("the closed region saw %d connections, want 1 (no re-open)", got)
	}
	if got := connectionsSpent(identity); got != 2 {
		t.Errorf("the identity spent %d connections, want 2 (one per region at connect)", got)
	}
}

func TestAFailedReopenIsTriedOncePerRegionAndNotRepeatedByWaitingSends(t *testing.T) {
	first := startEntry(t, entryOptions{})
	second := startEntry(t, entryOptions{})
	identity := newIdentity(t)
	// A re-open fails only at the connect timeout, which is longer than a
	// failed re-open is remembered.
	config := configFor(identity, entryAt{Frankfurt, first}, entryAt{Amsterdam, second})
	config.ConnectTimeout = 1500 * time.Millisecond
	client := connectTo(t, config)

	first.closeAllConnections(t, 1)
	second.closeAllConnections(t, 1)
	waitUntilAllClosed(t, client)
	first.dropIncomingDatagrams()
	second.dropIncomingDatagrams()

	transaction := checkVector(t, "legacy_valid")
	errs := make([]error, 3)
	var group sync.WaitGroup
	for index := range errs {
		group.Add(1)
		go func() {
			defer group.Done()
			_, errs[index] = client.Send(t.Context(), transaction)
		}()
	}
	group.Wait()
	for index, err := range errs {
		if got := connectKindOf(t, err); got.Kind != ConnectTimeout || got.Region != Frankfurt {
			t.Errorf("send %d: error = %+v, want ConnectTimeout for frankfurt", index, got)
		}
	}
	// Two connections at connect and one re-open of each region.
	if got := connectionsSpent(identity); got != 4 {
		t.Errorf("the identity spent %d connections, want 4", got)
	}
	if len(first.receivedStreams()) != 0 || len(second.receivedStreams()) != 0 {
		t.Error("a stream reached an entry")
	}
}

func TestASendEndedDuringAReopenDoesNotLetTheNextSendSpendTheBudgetAgain(t *testing.T) {
	entry := startEntry(t, entryOptions{})
	identity := newIdentity(t)
	config := configFor(identity, entryAt{London, entry})
	config.ConnectTimeout = 2 * time.Second
	client := connectTo(t, config)

	entry.closeAllConnections(t, 1)
	waitUntilAllClosed(t, client)
	entry.dropIncomingDatagrams()
	// The caller stops waiting while the re-open waits for the handshake, then
	// sends again at once.
	send := func() error {
		ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
		defer cancel()
		_, err := client.Send(ctx, checkVector(t, "legacy_valid"))
		return err
	}
	if err := send(); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("the first send ended with %v, want the context's deadline", err)
	}
	if got := connectKindOf(t, send()); got.Kind != ConnectReopenCancelled || got.Region != London {
		t.Errorf("the next send's error = %+v, want ConnectReopenCancelled for london", got)
	}
	// One connection at connect and the ended re-open.
	if got := connectionsSpent(identity); got != 2 {
		t.Errorf("the identity spent %d connections, want 2", got)
	}
	if len(entry.receivedStreams()) != 0 {
		t.Error("a stream reached the entry")
	}
}

func TestAFailedReopenIsRememberedForOneSecondAndARefusedBudgetIsNot(t *testing.T) {
	entry := startEntry(t, entryOptions{})
	identity := newIdentity(t)
	client := connectTo(t, configFor(identity, entryAt{London, entry}))

	entry.rejectEveryIdentity()
	entry.closeAllConnections(t, 1)
	waitUntilAllClosed(t, client)
	var refusals [2]*ConnectError
	for index := range refusals {
		_, err := client.Send(t.Context(), checkVector(t, "legacy_valid"))
		refusals[index] = connectKindOf(t, err)
		if refusals[index].Region != London || refusals[index].Kind == ConnectBudgetExhausted {
			t.Fatalf("send %d: error = %+v, want the entry's refusal for london", index, refusals[index])
		}
	}
	if refusals[0].Kind != refusals[1].Kind {
		t.Errorf("the refusals differ: %v then %v", refusals[0].Kind, refusals[1].Kind)
	}
	// The second send got the remembered failure without a handshake.
	if got := entry.certificateChecks.Load(); got != 2 {
		t.Errorf("the entry checked a client certificate %d times, want 2", got)
	}

	entry.stopRejectingIdentities()
	time.Sleep(1100 * time.Millisecond)
	receipt, err := client.Send(t.Context(), checkVector(t, "legacy_valid"))
	if err != nil {
		t.Fatal(err)
	}
	if receipt.Region() != London {
		t.Errorf("sent through %s, want london", receipt.Region())
	}
	if got := entry.certificateChecks.Load(); got != 3 {
		t.Errorf("the entry checked a client certificate %d times, want 3", got)
	}

	// Use up the rest of the budget, then lose the connection again.
	for {
		if _, ok := takeConnection(identity.PublicKeyBytes(), ConnectionsPerMinute); !ok {
			break
		}
	}
	entry.closeAllConnections(t, 2)
	waitUntilAllClosed(t, client)
	retryAfter := func() time.Duration {
		_, err := client.Send(t.Context(), checkVector(t, "legacy_valid"))
		got := connectKindOf(t, err)
		if got.Kind != ConnectBudgetExhausted {
			t.Fatalf("error = %+v, want ConnectBudgetExhausted", got)
		}
		return got.RetryAfter
	}
	first := retryAfter()
	time.Sleep(50 * time.Millisecond)
	if second := retryAfter(); second >= first {
		t.Errorf("retry after %v then %v: a refused budget was remembered instead of counted again", first, second)
	}
}
