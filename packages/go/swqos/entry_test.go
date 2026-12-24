package swqos

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/netip"
	"slices"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
)

// fakeEntry is a local stand-in for an SWQoS Premium QUIC entry, built on a
// quic-go server in the test binary only. It copies the entry behaviour the
// SDK data records (transport parameters, ALPN, mandatory client
// certificate), records every connection and the bytes of every stream it
// receives, and can be told to stop streams, drop every datagram that reaches
// it, or reject every identity.
//
// A rejection by the client certificate check reaches the client as a TLS
// alert with no reason text, so this entry cannot reproduce the allowlist
// reason of a real entry; classifyConnect is tested with that reason
// directly.
type fakeEntry struct {
	options entryOptions
	address netip.AddrPort
	public  ed25519.PublicKey

	listener  *quic.Listener
	transport *quic.Transport
	socket    *net.UDPConn
	stop      context.CancelFunc
	serving   sync.WaitGroup

	dropping          atomic.Bool
	rejecting         atomic.Bool
	certificateChecks atomic.Int64

	mu          sync.Mutex
	connections int
	closed      int
	streams     [][]byte
	serverNames []string
	open        []*quic.Conn
}

// entryOptions is how a fakeEntry behaves.
type entryOptions struct {
	// allowlist holds the accepted public keys; nil accepts every key.
	allowlist [][32]byte
	// alpn is the application protocol the entry speaks; "" is the SDK's.
	alpn string
	// refuseStreams makes the entry allow no incoming streams.
	refuseStreams bool
	// verifyDelay is the time the client-certificate check takes.
	verifyDelay time.Duration
	// rejectReason rejects every client certificate.
	rejectReason string
	// certificateKey presents a certificate for this public key while signing
	// the handshake with the entry's own key.
	certificateKey *[32]byte
	// stopStreamsWith answers every stream with STOP_SENDING and this code.
	stopStreamsWith *quic.StreamErrorCode
	// streamWindow is the number of bytes of one stream the entry accepts
	// before it reads; 0 is the size of the largest transaction.
	streamWindow uint64
}

// startEntry starts an entry on a loopback port. The test's cleanup stops it.
func startEntry(t *testing.T, options entryOptions) *fakeEntry {
	t.Helper()
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	certified := [32]byte(public)
	if options.certificateKey != nil {
		certified = *options.certificateKey
	}
	entry := &fakeEntry{options: options, public: public}
	protocol := options.alpn
	if protocol == "" {
		protocol = alpn
	}
	tlsConf := &tls.Config{
		Certificates: []tls.Certificate{{Certificate: [][]byte{ClientCertificateDER(certified)}, PrivateKey: private}},
		NextProtos:   []string{protocol},
		ClientAuth:   tls.RequireAnyClientCert,
		MinVersion:   tls.VersionTLS13,
		VerifyPeerCertificate: func(certificates [][]byte, _ [][]*x509.Certificate) error {
			return entry.verifyClient(certificates)
		},
	}
	window := uint64(maxStreamBytes)
	if options.streamWindow != 0 {
		window = options.streamWindow
	}
	maxUniStreams := int64(maxConcurrentUniStreams)
	if options.refuseStreams {
		maxUniStreams = -1
	}
	socket, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	entry.socket = socket
	entry.transport = &quic.Transport{Conn: &droppingConn{PacketConn: socket, socket: socket, dropping: &entry.dropping}}
	entry.listener, err = entry.transport.Listen(tlsConf, &quic.Config{
		MaxIncomingUniStreams:      maxUniStreams,
		MaxIncomingStreams:         -1,
		MaxIdleTimeout:             entryMaxIdleTimeoutMs * time.Millisecond,
		InitialStreamReceiveWindow: window,
		MaxStreamReceiveWindow:     window,
	})
	if err != nil {
		_ = socket.Close()
		t.Fatal(err)
	}
	entry.address = socket.LocalAddr().(*net.UDPAddr).AddrPort()
	var ctx context.Context
	ctx, entry.stop = context.WithCancel(context.Background())
	entry.serving.Add(1)
	go entry.accept(ctx)
	t.Cleanup(entry.shutdown)
	return entry
}

func (e *fakeEntry) shutdown() {
	e.stop()
	_ = e.listener.Close()
	e.closeRecordedConnections()
	e.serving.Wait()
	_ = e.transport.Close()
	_ = e.socket.Close()
}

// verifyClient is the entry's client-certificate check: any certificate with
// an Ed25519 key, or only the allowlisted keys.
func (e *fakeEntry) verifyClient(certificates [][]byte) error {
	e.certificateChecks.Add(1)
	time.Sleep(e.options.verifyDelay)
	if e.options.rejectReason != "" {
		return errors.New(e.options.rejectReason)
	}
	if len(certificates) == 0 {
		return errors.New("no client certificate")
	}
	key, ok := CertificatePublicKey(certificates[0])
	if !ok || e.rejecting.Load() {
		return errors.New("Pubkey is not present in whitelist")
	}
	if e.options.allowlist != nil && !slices.Contains(e.options.allowlist, key) {
		return errors.New("Pubkey is not present in whitelist")
	}
	return nil
}

func (e *fakeEntry) accept(ctx context.Context) {
	defer e.serving.Done()
	for {
		conn, err := e.listener.Accept(ctx)
		if err != nil {
			return
		}
		e.serving.Add(1)
		go e.serve(ctx, conn)
	}
}

func (e *fakeEntry) serve(ctx context.Context, conn *quic.Conn) {
	defer e.serving.Done()
	e.mu.Lock()
	e.connections++
	e.serverNames = append(e.serverNames, conn.ConnectionState().TLS.ServerName)
	e.open = append(e.open, conn)
	e.mu.Unlock()
	defer func() {
		e.mu.Lock()
		e.closed++
		e.mu.Unlock()
	}()
	for {
		stream, err := conn.AcceptUniStream(ctx)
		if err != nil {
			return
		}
		if code := e.options.stopStreamsWith; code != nil {
			stream.CancelRead(*code)
			continue
		}
		data, err := io.ReadAll(io.LimitReader(stream, 64*1024))
		if err != nil {
			continue
		}
		e.mu.Lock()
		e.streams = append(e.streams, data)
		e.mu.Unlock()
	}
}

// droppingConn discards every datagram that reaches the entry while dropping
// is set, before its QUIC stack reads it.
type droppingConn struct {
	net.PacketConn
	socket   *net.UDPConn
	dropping *atomic.Bool
}

// SetReadBuffer and SyscallConn let quic-go size the socket's buffer as it
// would a plain UDP socket.
func (c *droppingConn) SetReadBuffer(bytes int) error { return c.socket.SetReadBuffer(bytes) }

func (c *droppingConn) SyscallConn() (syscall.RawConn, error) { return c.socket.SyscallConn() }

func (c *droppingConn) ReadFrom(buffer []byte) (int, net.Addr, error) {
	for {
		n, address, err := c.PacketConn.ReadFrom(buffer)
		if err != nil || !c.dropping.Load() {
			return n, address, err
		}
	}
}

// serverIdentity is the entry's own public key in base58.
func (e *fakeEntry) serverIdentity() string { return base58Encode(e.public) }

// receivedStreams returns the bytes of every stream received, in arrival
// order.
func (e *fakeEntry) receivedStreams() [][]byte {
	e.mu.Lock()
	defer e.mu.Unlock()
	return slices.Clone(e.streams)
}

// connectionCount is the number of connections whose handshake the entry
// completed.
func (e *fakeEntry) connectionCount() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.connections
}

// closedCount is the number of completed connections that have since closed.
func (e *fakeEntry) closedCount() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.closed
}

// seenServerNames returns the TLS server names the clients asked for. The entry can
// record the first one a moment after Connect has returned.
func (e *fakeEntry) seenServerNames() []string {
	waitUntil(2*time.Second, func() bool { return e.connectionCount() > 0 })
	e.mu.Lock()
	defer e.mu.Unlock()
	return slices.Clone(e.serverNames)
}

// closeAllConnections closes every connection from the entry's side once the
// entry has recorded want connections in total. A client's Connect (and a
// re-open) returns when the client's handshake is done, before the entry
// hands the connection to its serve loop, so a close that did not wait would
// miss a connection the client still sees open.
func (e *fakeEntry) closeAllConnections(t *testing.T, want int) {
	t.Helper()
	if !waitUntil(5*time.Second, func() bool { return e.connectionCount() >= want }) {
		t.Fatalf("the entry recorded %d connections, want %d", e.connectionCount(), want)
	}
	e.closeRecordedConnections()
}

// closeRecordedConnections closes every connection the entry has recorded.
func (e *fakeEntry) closeRecordedConnections() {
	e.mu.Lock()
	open := slices.Clone(e.open)
	e.mu.Unlock()
	for _, conn := range open {
		_ = conn.CloseWithError(7, "entry closed the connection")
	}
}

// dropIncomingDatagrams drops every datagram that reaches the entry from now
// on: nothing sent after this call is acknowledged.
func (e *fakeEntry) dropIncomingDatagrams() { e.dropping.Store(true) }

// rejectEveryIdentity rejects every client certificate from now on, as an
// unregistered identity.
func (e *fakeEntry) rejectEveryIdentity() { e.rejecting.Store(true) }

// stopRejectingIdentities accepts client certificates again after
// rejectEveryIdentity.
func (e *fakeEntry) stopRejectingIdentities() { e.rejecting.Store(false) }

// waitUntil waits until condition holds, for at most limit.
func waitUntil(limit time.Duration, condition func() bool) bool {
	deadline := time.Now().Add(limit)
	for time.Now().Before(deadline) {
		if condition() {
			return true
		}
		time.Sleep(5 * time.Millisecond)
	}
	return condition()
}

// entryAt pairs a region with the entry that stands in for it.
type entryAt struct {
	region Region
	entry  *fakeEntry
}

// configFor connects identity to each entry under its region, in order, with
// short timeouts.
func configFor(identity *Identity, entries ...entryAt) Config {
	config := Config{
		Identity:       identity,
		Endpoints:      map[Region]netip.AddrPort{},
		ConnectTimeout: 3 * time.Second,
	}
	for _, at := range entries {
		config.Regions = append(config.Regions, at.region)
		config.Endpoints[at.region] = at.entry.address
	}
	return config
}

// connectTo connects and closes the client when the test ends.
func connectTo(t *testing.T, config Config) *Client {
	t.Helper()
	client, err := Connect(t.Context(), config)
	if err != nil {
		t.Fatalf("Connect: %v", err)
	}
	t.Cleanup(client.Close)
	return client
}

func newIdentity(t *testing.T) *Identity {
	t.Helper()
	return IdentityFromSeed(randomSeed(t))
}
