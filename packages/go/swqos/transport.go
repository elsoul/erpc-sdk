package swqos

import (
	"context"
	"crypto/ed25519"
	"crypto/tls"
	"errors"
	"net"
	"net/netip"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/qlogwriter"
)

const (
	// keepAlivePeriod is the keep-alive interval (the Agave QUIC client
	// value).
	keepAlivePeriod = time.Second
	// initialPacketSize lets one 1232-byte transaction plus QUIC overhead fit
	// one datagram.
	initialPacketSize = 1452
)

// clientCertificate builds the certificate presented to the entries: the
// fixed Agave layout around the identity's public key, signed for with the
// identity's seed. It fails for an identity whose seed was overwritten by
// Close.
func clientCertificate(identity *Identity) (*tls.Certificate, error) {
	if identity == nil || identity.key == nil {
		return nil, &ConfigError{Kind: ConfigMissingIdentity}
	}
	private := ed25519.NewKeyFromSeed(identity.key.seed[:])
	if [32]byte(private[32:]) != identity.key.publicKey {
		clear(private)
		return nil, &ConfigError{Kind: ConfigMissingIdentity}
	}
	return &tls.Certificate{
		Certificate: [][]byte{ClientCertificateDER(identity.key.publicKey)},
		PrivateKey:  private,
	}, nil
}

// tlsConfig is the TLS 1.3 configuration for every entry: the entry's
// application protocol and server name, the identity's client certificate,
// and no session resumption, so each connection is a full handshake the entry
// checks the client certificate in.
func tlsConfig(certificate *tls.Certificate) *tls.Config {
	return &tls.Config{
		MinVersion: tls.VersionTLS13,
		NextProtos: []string{alpn},
		ServerName: serverName,
		// The entries present self-signed certificates with no chain to
		// verify, and the provider does not keep their key stable, so neither
		// the chain, the name, nor an expected key is checked. InsecureSkipVerify
		// switches off only those checks: in TLS 1.3 crypto/tls still verifies
		// the server's CertificateVerify signature against the public key of
		// the certificate it presented, so a peer that does not hold the
		// private key of its certificate fails the handshake with a TLS
		// alert, which classifyConnect reports as ConnectServerAuthenticationFailed.
		// TestAnEntryWithoutTheKeyOfItsCertificateIsRefused holds that.
		InsecureSkipVerify: true,
		GetClientCertificate: func(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
			return certificate, nil
		},
	}
}

// quicConfig is the QUIC transport configuration of one connection: the
// keep-alive and idle timeout the entries expect, no streams opened by the
// entry, and trace to observe HANDSHAKE_DONE and acknowledgements.
func quicConfig(trace *connTrace, connectTimeout time.Duration) *quic.Config {
	return &quic.Config{
		KeepAlivePeriod:       keepAlivePeriod,
		MaxIdleTimeout:        entryMaxIdleTimeoutMs * time.Millisecond,
		HandshakeIdleTimeout:  connectTimeout,
		MaxIncomingStreams:    -1,
		MaxIncomingUniStreams: -1,
		InitialPacketSize:     initialPacketSize,
		Tracer: func(context.Context, bool, quic.ConnectionID) qlogwriter.Trace {
			return trace
		},
	}
}

// liveConn is one open connection with the socket and transport it owns.
type liveConn struct {
	conn      *quic.Conn
	transport *quic.Transport
	socket    *net.UDPConn
	trace     *connTrace
	info      ConnectionInfo
}

// open reports whether the connection has not been closed.
func (l *liveConn) open() bool { return l.conn.Context().Err() == nil }

// close closes the connection, telling the entry, and frees its socket.
func (l *liveConn) close(reason string) {
	_ = l.conn.CloseWithError(0, reason)
	releaseSocket(l.transport, l.socket)
}

func releaseSocket(transport *quic.Transport, socket *net.UDPConn) {
	_ = transport.Close()
	_ = socket.Close()
}

// listenFor binds an unspecified local UDP address of the family of address.
func listenFor(address netip.AddrPort) (*net.UDPConn, error) {
	if address.Addr().Is4() {
		return net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero})
	}
	return net.ListenUDP("udp6", &net.UDPAddr{IP: net.IPv6unspecified})
}

// connectOne opens one connection and returns once the entry has sent
// HANDSHAKE_DONE. A completed dial does not mean the entry accepted the
// identity: it may still close the connection about one round trip later, so
// only HANDSHAKE_DONE, received before any close, counts as accepted.
func (c *Client) connectOne(ctx context.Context, target target) (*liveConn, error) {
	region := target.region
	if !c.beginAttempt() {
		return nil, errClientClosed
	}
	defer c.attempts.Done()
	if retryAfter, ok := takeConnection(c.identity.key.publicKey, connectionsPerMinutePerIdentity); !ok {
		return nil, &ConnectError{Kind: ConnectBudgetExhausted, RetryAfter: retryAfter}
	}
	unreachable := func(err error) error {
		return &ConnectError{Kind: ConnectUnreachable, Region: region, Detail: peerText(err.Error())}
	}
	socket, err := listenFor(target.address)
	if err != nil {
		return nil, unreachable(err)
	}
	transport := &quic.Transport{Conn: socket}
	started := time.Now()
	dialCtx, cancel := context.WithTimeout(ctx, c.connectTimeout)
	defer cancel()
	defer context.AfterFunc(c.life, cancel)()
	trace := newConnTrace()
	// failed turns what ended the attempt into the error Connect returns: the
	// caller's own context error and a closed client are not entry failures.
	failed := func(err error) error {
		switch {
		case c.life.Err() != nil:
			return errClientClosed
		case ctx.Err() != nil:
			return ctx.Err()
		}
		return classifyConnect(region, c.identity.PublicKey(), c.connectTimeout, err)
	}
	conn, err := transport.Dial(dialCtx, net.UDPAddrFromAddrPort(target.address), c.tls, quicConfig(trace, c.connectTimeout))
	if err != nil {
		releaseSocket(transport, socket)
		return nil, failed(err)
	}
	live := &liveConn{conn: conn, transport: transport, socket: socket, trace: trace}
	select {
	case <-trace.confirmed:
	case <-conn.Context().Done():
		live.close("connect failed")
		return nil, failed(context.Cause(conn.Context()))
	case <-dialCtx.Done():
		live.close("handshake timeout")
		return nil, failed(context.DeadlineExceeded)
	}
	if conn.Context().Err() != nil {
		live.close("connect failed")
		return nil, failed(context.Cause(conn.Context()))
	}
	live.info = ConnectionInfo{
		Region:         region,
		Address:        target.address,
		Handshake:      time.Since(started),
		RTT:            conn.ConnectionStats().SmoothedRTT,
		ServerIdentity: serverIdentity(conn),
		Open:           true,
	}
	return live, nil
}

// serverIdentity is the public key of the certificate the entry presented in
// base58, or "" when it is not an Ed25519 certificate.
func serverIdentity(conn *quic.Conn) string {
	certificates := conn.ConnectionState().TLS.PeerCertificates
	if len(certificates) == 0 {
		return ""
	}
	key, ok := CertificatePublicKey(certificates[0].Raw)
	if !ok {
		return ""
	}
	return base58Encode(key[:])
}

// errClientClosed is what an operation on a closed Client returns.
var errClientClosed = &SendError{Kind: SendConnectionLost, Detail: "the client is closed"}

// stoppedBy reports the code of a stream the entry stopped, from an error a
// stream method returned.
func stoppedBy(err error) (code uint64, ok bool) {
	var streamError *quic.StreamError
	if errors.As(err, &streamError) && streamError.Remote {
		return uint64(streamError.ErrorCode), true
	}
	return 0, false
}
