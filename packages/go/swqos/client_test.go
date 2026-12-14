package swqos

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"os"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/qlog"
)

// checkVector returns the bytes of a named shared check vector.
func checkVector(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile("../../../registry/swqos-check-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors checkVectors
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	for _, vector := range vectors.Vectors {
		if vector.Name == name {
			transaction, err := hex.DecodeString(vector.Hex)
			if err != nil {
				t.Fatal(err)
			}
			return transaction
		}
	}
	t.Fatalf("no check vector named %q", name)
	return nil
}

func connectKindOf(t *testing.T, err error) *ConnectError {
	t.Helper()
	var connectError *ConnectError
	if !errors.As(err, &connectError) {
		t.Fatalf("error %v is not a *ConnectError", err)
	}
	return connectError
}

func sendErrorOf(t *testing.T, err error) *SendError {
	t.Helper()
	var sendError *SendError
	if !errors.As(err, &sendError) {
		t.Fatalf("error %v is not a *SendError", err)
	}
	return &SendError{Kind: sendError.Kind, Region: sendError.Region, HandedOff: sendError.HandedOff, Code: sendError.Code}
}

func TestConnectWaitsForTheEntryToConfirmAndRecordsItsServerIdentity(t *testing.T) {
	// The entry takes this long to check the client certificate, and only
	// then sends HANDSHAKE_DONE. The client finishes its own handshake first,
	// so a Connect that did not wait for HANDSHAKE_DONE would return before
	// the delay is over.
	const verifyDelay = 400 * time.Millisecond
	entry := startEntry(t, entryOptions{verifyDelay: verifyDelay})
	started := time.Now()
	client := connectTo(t, configFor(newIdentity(t), entryAt{Frankfurt, entry}))
	if elapsed := time.Since(started); elapsed < verifyDelay {
		t.Errorf("Connect returned after %v, before the entry's %v check ended: it did not wait for HANDSHAKE_DONE", elapsed, verifyDelay)
	}

	connections := client.Connections()
	if len(connections) != 1 {
		t.Fatalf("%d connections, want 1", len(connections))
	}
	info := connections[0]
	if info.Region != Frankfurt || !info.Open || info.Address != entry.address {
		t.Errorf("connection = %+v, want an open frankfurt connection to the entry", info)
	}
	if info.Handshake < verifyDelay {
		t.Errorf("handshake time %v is shorter than the entry's %v check", info.Handshake, verifyDelay)
	}
	// The entry's key is random, so no bundled data could hold it: the SDK
	// records the key it saw and compares it with nothing.
	if info.ServerIdentity != entry.serverIdentity() {
		t.Errorf("server identity = %q, want the entry's key %q", info.ServerIdentity, entry.serverIdentity())
	}
	if warnings := client.Warnings(); len(warnings) != 0 {
		t.Errorf("warnings = %+v, want none", warnings)
	}
	if names := entry.seenServerNames(); len(names) != 1 || names[0] != serverName {
		t.Errorf("the entry saw server names %q, want the SDK data's name", names)
	}
}

func TestTheDefaultProviderIsNamedErpcSwqos(t *testing.T) {
	entry := startEntry(t, entryOptions{})
	// Config.Provider is not set: this is what a caller writes first.
	client := connectTo(t, configFor(newIdentity(t), entryAt{Frankfurt, entry}))
	if client.Provider() != "erpc_swqos" || client.Provider() != ErpcSwqos {
		t.Errorf("provider = %q, want erpc_swqos", client.Provider())
	}
}

func TestAnAlpnMismatchIsReported(t *testing.T) {
	entry := startEntry(t, entryOptions{alpn: "another-protocol"})
	_, err := Connect(t.Context(), configFor(newIdentity(t), entryAt{London, entry}))
	if got := connectKindOf(t, err); got.Kind != ConnectAlpnMismatch || got.Region != London {
		t.Fatalf("Connect error = %+v, want ConnectAlpnMismatch for london", got)
	}
}

func TestSendWritesOneStreamWithTheExactBytes(t *testing.T) {
	entry := startEntry(t, entryOptions{})
	client := connectTo(t, configFor(newIdentity(t), entryAt{Tokyo, entry}))
	transaction := checkVector(t, "v1_above_legacy_limit")
	checked, err := CheckTransaction(transaction)
	if err != nil {
		t.Fatal(err)
	}
	receipt, err := client.Send(t.Context(), transaction)
	if err != nil {
		t.Fatal(err)
	}
	if receipt.Signature() != checked.Signature() || receipt.Region() != Tokyo || receipt.Size() != len(transaction) {
		t.Errorf("receipt = %s in %s, %d bytes; want %s in tokyo, %d bytes",
			receipt.Signature(), receipt.Region(), receipt.Size(), checked.Signature(), len(transaction))
	}
	if !waitUntil(2*time.Second, func() bool { return len(entry.receivedStreams()) > 0 }) {
		t.Fatal("the entry received no stream")
	}
	if streams := entry.receivedStreams(); len(streams) != 1 || !bytes.Equal(streams[0], transaction) {
		t.Errorf("the entry received %d streams, want the one with the transaction's bytes", len(streams))
	}
}

func TestSendRefusesATransactionThatFailsTheCheckBeforeOpeningAStream(t *testing.T) {
	entry := startEntry(t, entryOptions{})
	client := connectTo(t, configFor(newIdentity(t), entryAt{Singapore, entry}))
	_, err := client.Send(t.Context(), checkVector(t, "legacy_empty_signature"))
	var checkError *CheckError
	if !errors.As(err, &checkError) || checkError.Kind != CheckEmptySignature || checkError.Index != 0 {
		t.Fatalf("Send error = %v, want CheckEmptySignature at index 0", err)
	}
	time.Sleep(100 * time.Millisecond)
	if streams := entry.receivedStreams(); len(streams) != 0 {
		t.Errorf("the entry received %d streams, want none", len(streams))
	}
}

func TestAcknowledgedReportsWhetherTheEntryReceivedTheBytes(t *testing.T) {
	reading := startEntry(t, entryOptions{})
	deaf := startEntry(t, entryOptions{})
	transaction := checkVector(t, "legacy_valid")

	client := connectTo(t, configFor(newIdentity(t), entryAt{Ny, reading}))
	receipt, err := client.Send(t.Context(), transaction)
	if err != nil {
		t.Fatal(err)
	}
	acknowledged, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	if err := receipt.Acknowledged(acknowledged); err != nil {
		t.Fatalf("a reading entry: Acknowledged = %v, want nil", err)
	}

	client = connectTo(t, configFor(newIdentity(t), entryAt{Ny, deaf}))
	if !waitUntil(2*time.Second, func() bool { return deaf.connectionCount() == 1 }) {
		t.Fatal("the entry did not complete the connection")
	}
	deaf.dropIncomingDatagrams()
	receipt, err = client.Send(t.Context(), transaction)
	if err != nil {
		t.Fatal(err)
	}
	waiting, cancelWaiting := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancelWaiting()
	if err := receipt.Acknowledged(waiting); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a deaf entry: Acknowledged = %v, want to still be waiting", err)
	}
	deaf.closeAllConnections(t, 1)
	lost, cancelLost := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancelLost()
	err = receipt.Acknowledged(lost)
	if got := sendErrorOf(t, err); got.Kind != SendConnectionLost || !got.HandedOff {
		t.Errorf("after the entry closed: Acknowledged = %v, want SendConnectionLost with HandedOff", err)
	}
	if streams := deaf.receivedStreams(); len(streams) != 0 {
		t.Errorf("the deaf entry received %d streams, want none", len(streams))
	}
}

func TestAFailedSendIsNotWrittenAgainToAnyRegion(t *testing.T) {
	full := startEntry(t, entryOptions{refuseStreams: true})
	spare := startEntry(t, entryOptions{})
	config := configFor(newIdentity(t), entryAt{Frankfurt, full}, entryAt{Amsterdam, spare})
	config.SendTimeout = 300 * time.Millisecond
	client := connectTo(t, config)

	_, err := client.Send(t.Context(), checkVector(t, "legacy_valid"))
	if got := sendErrorOf(t, err); got.Kind != SendTimeout || got.Region != Frankfurt {
		t.Fatalf("Send error = %v, want SendTimeout for frankfurt", err)
	}
	time.Sleep(200 * time.Millisecond)
	if len(full.receivedStreams()) != 0 || len(spare.receivedStreams()) != 0 {
		t.Errorf("streams reached the entries after a failed send: full %d, spare %d", len(full.receivedStreams()), len(spare.receivedStreams()))
	}
	if full.connectionCount() != 1 || spare.connectionCount() != 1 {
		t.Errorf("connections = %d and %d, want one each", full.connectionCount(), spare.connectionCount())
	}
}

func TestASendGoesOnToTheNextRegionWhenAReopenIsRefused(t *testing.T) {
	refusing := startEntry(t, entryOptions{})
	accepting := startEntry(t, entryOptions{})
	client := connectTo(t, configFor(newIdentity(t), entryAt{Frankfurt, refusing}, entryAt{Amsterdam, accepting}))

	refusing.rejectEveryIdentity()
	refusing.closeAllConnections(t, 1)
	accepting.closeAllConnections(t, 1)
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
	receipt, err := client.Send(t.Context(), checkVector(t, "legacy_valid"))
	if err != nil {
		t.Fatal(err)
	}
	if receipt.Region() != Amsterdam {
		t.Errorf("sent through %s, want amsterdam", receipt.Region())
	}
	if !waitUntil(2*time.Second, func() bool { return len(accepting.receivedStreams()) == 1 }) {
		t.Error("the accepting entry received no stream")
	}
	if len(refusing.receivedStreams()) != 0 {
		t.Error("the refusing entry received a stream")
	}
	if checks := refusing.certificateChecks.Load(); checks != 2 {
		t.Errorf("the refusing entry checked a client certificate %d times, want 2 (the first connection and one re-open)", checks)
	}
}

func TestAnEntryWithoutTheKeyOfItsCertificateIsRefused(t *testing.T) {
	other := newIdentity(t).PublicKeyBytes()
	entry := startEntry(t, entryOptions{certificateKey: &other})
	_, err := Connect(t.Context(), configFor(newIdentity(t), entryAt{Frankfurt, entry}))
	got := connectKindOf(t, err)
	if got.Kind != ConnectServerAuthenticationFailed || got.Region != Frankfurt {
		t.Fatalf("Connect error = %+v, want ConnectServerAuthenticationFailed for frankfurt", got)
	}
	if !regexp.MustCompile(`Do not send`).MatchString(got.NextStep()) {
		t.Errorf("next step %q does not tell the caller not to send", got.NextStep())
	}
}

func TestNearestKeepsTheFastestHandshakesAndClosesTheRest(t *testing.T) {
	slow := entryOptions{verifyDelay: 300 * time.Millisecond}
	slowFrankfurt := startEntry(t, slow)
	fastLondon := startEntry(t, entryOptions{})
	slowAmsterdam := startEntry(t, slow)
	config := configFor(newIdentity(t),
		entryAt{Frankfurt, slowFrankfurt}, entryAt{London, fastLondon}, entryAt{Amsterdam, slowAmsterdam})
	config.Nearest = 1
	client := connectTo(t, config)

	connections := client.Connections()
	if len(connections) != 1 || connections[0].Region != London {
		t.Fatalf("connections = %+v, want only london", connections)
	}
	for _, entry := range []*fakeEntry{slowFrankfurt, slowAmsterdam} {
		if !waitUntil(2*time.Second, func() bool { return entry.closedCount() == 1 }) {
			t.Error("an entry that was not among the nearest was not closed")
		}
	}
	if fastLondon.closedCount() != 0 {
		t.Error("the nearest entry was closed")
	}
	receipt, err := client.Send(t.Context(), checkVector(t, "v0_valid"))
	if err != nil {
		t.Fatal(err)
	}
	if receipt.Region() != London {
		t.Errorf("sent through %s, want london", receipt.Region())
	}
}

func TestAnEntryThatNeverAnswersIsATimeoutAfterTheConnectTimeout(t *testing.T) {
	silent, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = silent.Close() })
	config := Config{
		Identity:       newIdentity(t),
		Regions:        []Region{Tokyo},
		Endpoints:      map[Region]netip.AddrPort{Tokyo: silent.LocalAddr().(*net.UDPAddr).AddrPort()},
		ConnectTimeout: 300 * time.Millisecond,
	}
	started := time.Now()
	_, err = Connect(t.Context(), config)
	got := connectKindOf(t, err)
	if got.Kind != ConnectTimeout || got.Region != Tokyo || got.After != 300*time.Millisecond {
		t.Fatalf("Connect error = %+v, want ConnectTimeout for tokyo after 300ms", got)
	}
	if elapsed := time.Since(started); elapsed > 2*time.Second {
		t.Errorf("Connect took %v to give up on a 300ms timeout", elapsed)
	}
}

func TestAStopFromTheEntryIsReportedAsStreamStoppedWithItsCode(t *testing.T) {
	// The entry stops the stream once its first bytes arrive, before the
	// whole transaction fits its receive window, so Send is still writing.
	code := quic.StreamErrorCode(9)
	entry := startEntry(t, entryOptions{stopStreamsWith: &code, streamWindow: 100})
	client := connectTo(t, configFor(newIdentity(t), entryAt{Ny, entry}))
	_, err := client.Send(t.Context(), checkVector(t, "v1_above_legacy_limit"))
	if got := sendErrorOf(t, err); got.Kind != SendStreamStopped || got.Code != 9 || got.Region != Ny {
		t.Fatalf("Send error = %v, want SendStreamStopped with code 9 for ny", err)
	}

	// A stop that reaches the client after Send returned is reported by
	// Acknowledged, also when it travels in the packet that acknowledges the
	// bytes. The order is the entry's: quic-go acknowledges first, so the
	// packets are fed to the trace directly.
	stopped := func(frames ...any) error {
		trace := newConnTrace()
		const stream = 2
		watch := trace.watch(stream, 300)
		header := func(number qlog.PacketNumber) qlog.PacketHeader {
			return qlog.PacketHeader{PacketType: qlog.PacketType1RTT, PacketNumber: number}
		}
		trace.RecordEvent(qlog.PacketSent{
			Header: header(3),
			Frames: []qlog.Frame{{Frame: &qlog.StreamFrame{StreamID: stream, Offset: 0, Length: 300, Fin: true}}},
		})
		received := qlog.PacketReceived{Header: header(9)}
		for _, frame := range frames {
			received.Frames = append(received.Frames, qlog.Frame{Frame: frame})
		}
		trace.RecordEvent(received)
		receipt := &Receipt{region: Ny, connection: context.Background(), watch: watch}
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()
		return receipt.Acknowledged(ctx)
	}
	acknowledgement := &qlog.AckFrame{AckRanges: []qlog.AckRange{{Smallest: 3, Largest: 3}}}
	stop := &qlog.StopSendingFrame{StreamID: 2, ErrorCode: 9}
	if err := stopped(acknowledgement); err != nil {
		t.Errorf("an acknowledgement alone: Acknowledged = %v, want nil", err)
	}
	if got := sendErrorOf(t, stopped(acknowledgement, stop)); got.Kind != SendStreamStopped || got.Code != 9 || got.Region != Ny {
		t.Errorf("a stop in the acknowledging packet: error = %+v, want SendStreamStopped with code 9 for ny", got)
	}
}

func TestConfigErrorsNameTheFieldToFix(t *testing.T) {
	entry := startEntry(t, entryOptions{})
	identity := newIdentity(t)
	cases := []struct {
		name   string
		config Config
		want   ConfigKind
	}{
		{"two identity sources", Config{Identity: identity, IdentityFile: "unused", Regions: []Region{Ny}}, ConfigInvalidOption},
		{"no identity", Config{Regions: []Region{Ny}}, ConfigMissingIdentity},
		{"no regions", Config{Identity: identity}, ConfigNoRegions},
		{"a region twice", Config{Identity: identity, Regions: []Region{Ny, Ny}}, ConfigDuplicateRegion},
		{"more nearest than regions", Config{Identity: identity, Regions: []Region{Ny}, Nearest: 2}, ConfigInvalidNearest},
		{"an unknown region", Config{Identity: identity, Regions: []Region{"moon"}, Endpoints: map[Region]netip.AddrPort{"moon": entry.address}}, ConfigInvalidOption},
		{"an address that is not valid", Config{Identity: identity, Regions: []Region{Ny}, Endpoints: map[Region]netip.AddrPort{Ny: {}}}, ConfigInvalidAddress},
		{"an unknown provider", Config{Identity: identity, Regions: []Region{Ny}, Provider: "other", Endpoints: map[Region]netip.AddrPort{Ny: entry.address}}, ConfigInvalidOption},
	}
	field := regexp.MustCompile("`Config\\.(\\w+)`")
	for _, test := range cases {
		_, err := Connect(t.Context(), test.config)
		var configError *ConfigError
		if !errors.As(err, &configError) || configError.Kind != test.want {
			t.Errorf("%s: Connect error = %v, want kind %v", test.name, err, test.want)
		}
	}
	// Every field a next step names exists on Config.
	for kind := ConfigIdentityEnvMissing; kind <= ConfigInvalidOption; kind++ {
		for _, named := range field.FindAllStringSubmatch((&ConfigError{Kind: kind}).NextStep(), -1) {
			if _, ok := reflect.TypeFor[Config]().FieldByName(named[1]); !ok {
				t.Errorf("the next step of %v names Config.%s, which does not exist", kind, named[1])
			}
		}
	}
}

func TestAnOptionThatContradictsAnotherIsAnInvalidOptionNamingBoth(t *testing.T) {
	_, err := Connect(t.Context(), Config{Identity: newIdentity(t), IdentityFile: "unused", Regions: []Region{Ny}})
	var configError *ConfigError
	if !errors.As(err, &configError) || configError.Kind != ConfigInvalidOption {
		t.Fatalf("Connect error = %v, want ConfigInvalidOption", err)
	}
	if configError.Option != "Identity and IdentityFile" {
		t.Errorf("Option = %q, want %q", configError.Option, "Identity and IdentityFile")
	}
	if !strings.Contains(configError.Error(), configError.Option) {
		t.Errorf("the message %q does not name the options", configError.Error())
	}
}

func TestTheConnectionBudgetIsPerIdentityAndRefusesTheNinthAttemptInAMinute(t *testing.T) {
	identity := newIdentity(t)
	public := identity.PublicKeyBytes()
	for attempt := range ConnectionsPerMinute {
		if _, ok := takeConnection(public, ConnectionsPerMinute); !ok {
			t.Fatalf("attempt %d was refused inside the budget", attempt+1)
		}
	}
	retryAfter, ok := takeConnection(public, ConnectionsPerMinute)
	if ok || retryAfter <= 0 || retryAfter > time.Minute {
		t.Fatalf("the attempt over the budget gave retry after %v, ok %v", retryAfter, ok)
	}
	if _, ok := takeConnection(newIdentity(t).PublicKeyBytes(), ConnectionsPerMinute); !ok {
		t.Error("another identity was refused by this identity's budget")
	}

	// Connect reports the refusal without reaching any entry.
	_, err := Connect(t.Context(), Config{Identity: identity, Regions: []Region{Ny}})
	if got := connectKindOf(t, err); got.Kind != ConnectBudgetExhausted || got.RetryAfter <= 0 {
		t.Errorf("Connect error = %+v, want ConnectBudgetExhausted with a retry time", got)
	}
}

func TestTheBudgetNextStepCountsOtherProcessesAgainstTheSameLimit(t *testing.T) {
	identity := newIdentity(t)
	for range ConnectionsPerMinute {
		takeConnection(identity.PublicKeyBytes(), ConnectionsPerMinute)
	}
	_, err := Connect(t.Context(), Config{Identity: identity, Regions: []Region{Ny}})
	got := connectKindOf(t, err)
	if got.Kind != ConnectBudgetExhausted {
		t.Fatalf("Connect error = %v, want ConnectBudgetExhausted", err)
	}
	if next := got.NextStep(); !strings.Contains(next, "other processes using the same identity count against the same limit") {
		t.Errorf("next step %q does not say that other processes count against the same limit", next)
	}
}
