package swqos

// The client: connecting to the entries, what it reports about them, and closing.

import (
	"cmp"
	"context"
	"crypto/ed25519"
	"crypto/tls"
	"errors"
	"net/netip"
	"slices"
	"sync"
	"time"
)

// The values the SDK data holds for SWQoS Premium.
const (
	// DataAsOf is the date the bundled entry data (addresses, limits) was last
	// confirmed, YYYY-MM-DD.
	DataAsOf = dataAsOf
	// MaxStreamBytes is the largest transaction one entry stream accepts, in
	// bytes.
	MaxStreamBytes = maxStreamBytes
	// MaxConcurrentStreams is the number of concurrent streams one entry
	// connection allows.
	MaxConcurrentStreams = maxConcurrentUniStreams
	// ConnectionsPerMinute is the number of new connections the SDK opens per
	// identity per minute, counted in this process across every region. The
	// entry operator's limit is per identity, so other processes using the
	// same identity count against it too; this process does not see them.
	ConnectionsPerMinute = connectionsPerMinutePerIdentity
	// ALPN is the application protocol the entries expect.
	ALPN = alpn
)

// ConnectionInfo describes one connection.
type ConnectionInfo struct {
	// Region is the connection's region.
	Region Region
	// Address is the entry address.
	Address netip.AddrPort
	// Handshake is the time from the first packet until the entry confirmed the
	// handshake.
	Handshake time.Duration
	// RTT is the round-trip estimate when the handshake completed.
	RTT time.Duration
	// ServerIdentity is the public key of the certificate the entry presented,
	// in base58, or "" when it is not readable. It is reported for diagnostics
	// only: the SDK does not compare it with any expected key, because the
	// provider does not keep it stable.
	ServerIdentity string
	// Open reports whether the connection is still open.
	Open bool
}

// WarningKind names a warning.
type WarningKind int

const (
	// WarningRegionUnavailable means a Nearest candidate could not be
	// connected.
	WarningRegionUnavailable WarningKind = iota + 1
)

// String returns the kind's name.
func (k WarningKind) String() string {
	if k == WarningRegionUnavailable {
		return "region_unavailable"
	}
	return ""
}

// Warning is something worth knowing that did not stop the connection.
type Warning struct {
	Kind WarningKind
	// Region is the region concerned.
	Region Region
	// Reason says why, escaped and bounded like the text of a ConnectError.
	Reason string
}

// Client holds connections to SWQoS Premium entries and sends signed Solana
// transactions through them.
//
// Each region holds one QUIC connection, kept alive with a 1-second keep-alive
// and a 30-second idle timeout. A transaction is one unidirectional stream;
// Send returns once the bytes are handed to QUIC and never resends on its own,
// to the same region or another. A Client is safe for concurrent use.
//
// The SDK accepts signed transactions with or without a tip instruction.
// Without a tip, the transaction is still sent to the leader's TPU over the
// staked SWQoS connection. If it carries a tip that meets the conditions in
// the SWQoS Premium guide and the slot's leader runs a block engine that
// SWQoS Premium is connected to, the transaction is also sent to that block
// engine. In other slots, the tip adds no delivery path.
type Client struct {
	provider       Provider
	identity       *Identity
	ownsIdentity   bool
	certificate    *tls.Certificate
	tls            *tls.Config
	connectTimeout time.Duration
	sendTimeout    time.Duration

	// life is canceled by Close, so attempts in flight stop.
	life     context.Context
	stopLife context.CancelFunc
	// attempts counts connection attempts in flight.
	attempts sync.WaitGroup

	mu       sync.Mutex
	closed   bool
	warnings []Warning
	slots    []*slot

	// reopen is held while closed connections are re-opened, so concurrent
	// sends do not each spend the connection budget. It is a channel so the
	// wait can end with the caller's context.
	reopen chan struct{}
	// reopened is the latest finished re-open, whose error the sends that
	// waited for it return.
	reopened lastReopen
}

// slot is one region's place in the send order.
type slot struct {
	target target
	live   *liveConn // guarded by Client.mu
	// reopenFailure is how the last re-open of the region failed; guarded by
	// Client.mu.
	reopenFailure *reopenFailure
}

// Connect opens the connections. It returns once every named region (or
// every kept Nearest region) has confirmed the handshake.
//
// A canceled or expired ctx ends Connect with the context's error. The
// returned error is otherwise a *ConfigError or a *ConnectError.
func Connect(ctx context.Context, config Config) (client *Client, err error) {
	identity, owned, err := config.identity()
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil && owned {
			identity.Close()
		}
	}()
	provider := config.Provider
	if provider == "" {
		provider = ErpcSwqos
	}
	if provider != ErpcSwqos {
		return nil, &ConfigError{
			Kind:    ConfigInvalidOption,
			Option:  "Provider",
			Problem: "provider " + string(provider) + " is not supported; the only one is " + string(ErpcSwqos),
		}
	}
	candidates, err := config.candidates()
	if err != nil {
		return nil, err
	}
	targets, err := config.targets(candidates)
	if err != nil {
		return nil, err
	}
	certificate, err := clientCertificate(identity)
	if err != nil {
		return nil, err
	}
	c := &Client{
		provider:       provider,
		identity:       identity,
		ownsIdentity:   owned,
		certificate:    certificate,
		tls:            tlsConfig(certificate),
		connectTimeout: orDefault(config.ConnectTimeout, defaultConnectTimeout),
		sendTimeout:    orDefault(config.SendTimeout, defaultSendTimeout),
		reopen:         make(chan struct{}, 1),
	}
	c.life, c.stopLife = context.WithCancel(context.Background())
	defer func() {
		if err != nil {
			c.shutdown()
		}
	}()
	if err := c.openAll(ctx, targets, config.Nearest); err != nil {
		return nil, err
	}
	return c, nil
}

func orDefault(value, fallback time.Duration) time.Duration {
	if value <= 0 {
		return fallback
	}
	return value
}

// openAll connects every target at once and keeps the connections the
// configuration asks for.
func (c *Client) openAll(ctx context.Context, targets []target, nearest int) error {
	type attempt struct {
		live *liveConn
		err  error
	}
	attempts := make([]attempt, len(targets))
	var group sync.WaitGroup
	for index, target := range targets {
		group.Add(1)
		go func() {
			defer group.Done()
			attempts[index].live, attempts[index].err = c.connectOne(ctx, target)
		}()
	}
	group.Wait()

	var live []*slot
	var firstError error
	for index, result := range attempts {
		switch {
		case result.err == nil:
			live = append(live, &slot{target: targets[index], live: result.live})
		case nearest > 0 && !isContextOrClosed(ctx, result.err):
			c.warnings = append(c.warnings, Warning{
				Kind:   WarningRegionUnavailable,
				Region: targets[index].region,
				Reason: warningReason(result.err),
			})
			if firstError == nil {
				firstError = result.err
			}
		default:
			for _, kept := range live {
				kept.live.close("connect failed")
			}
			for _, rest := range attempts[index+1:] {
				if rest.live != nil {
					rest.live.close("connect failed")
				}
			}
			return result.err
		}
	}
	if nearest > 0 {
		slices.SortStableFunc(live, func(a, b *slot) int {
			return cmp.Compare(a.live.info.Handshake, b.live.info.Handshake)
		})
		for _, loser := range live[min(nearest, len(live)):] {
			loser.live.close("not among the nearest")
		}
		live = live[:min(nearest, len(live))]
		if len(live) == 0 {
			if firstError == nil {
				firstError = &ConnectError{Kind: ConnectTimeout, Region: targets[0].region, After: c.connectTimeout}
			}
			return firstError
		}
	}
	c.slots = live
	return nil
}

// warningReason is the text of a Warning for a region that could not be
// connected: the SDK's sentence with the entry's own text, without the next
// step.
func warningReason(err error) string {
	var connectError *ConnectError
	if errors.As(err, &connectError) {
		return peerText(connectError.messageWithDetail())
	}
	return peerText(err.Error())
}

// isContextOrClosed reports whether err ends Connect rather than one region:
// the caller's context ended, or the client was closed.
func isContextOrClosed(ctx context.Context, err error) bool {
	return ctx.Err() != nil || errors.Is(err, errClientClosed)
}

// beginAttempt registers a connection attempt in flight, unless the client is
// closed.
func (c *Client) beginAttempt() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return false
	}
	c.attempts.Add(1)
	return true
}

// Provider returns the provider the client is connected to.
func (c *Client) Provider() Provider { return c.provider }

// Identity returns the identity public key in base58.
func (c *Client) Identity() string { return c.identity.PublicKey() }

// Connections returns the current connections, in send order.
func (c *Client) Connections() []ConnectionInfo {
	c.mu.Lock()
	defer c.mu.Unlock()
	infos := make([]ConnectionInfo, 0, len(c.slots))
	for _, slot := range c.slots {
		if slot.live == nil {
			continue
		}
		info := slot.live.info
		info.Open = slot.live.open()
		infos = append(infos, info)
	}
	return infos
}

// Warnings returns what was recorded while connecting, for example a Nearest
// candidate that could not be connected.
func (c *Client) Warnings() []Warning {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Clone(c.warnings)
}

// Close closes every connection and stops attempts in flight. When the
// Client read the identity itself (IdentityEnv or IdentityFile) it also
// overwrites that identity's secret. Close is idempotent.
func (c *Client) Close() {
	c.shutdown()
}

func (c *Client) shutdown() {
	c.mu.Lock()
	c.closed = true
	var lives []*liveConn
	for _, slot := range c.slots {
		if slot.live != nil {
			lives = append(lives, slot.live)
			slot.live = nil
		}
	}
	c.mu.Unlock()
	c.stopLife()
	c.attempts.Wait()
	for _, live := range lives {
		live.close("closed by client")
	}
	if private, ok := c.certificate.PrivateKey.(ed25519.PrivateKey); ok {
		clear(private)
	}
	if c.ownsIdentity {
		c.identity.Close()
	}
}
