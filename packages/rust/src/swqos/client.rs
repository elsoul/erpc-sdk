//! Connections and sends.

use std::{
    collections::HashMap,
    fmt,
    net::SocketAddr,
    path::Path,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant, SystemTime},
};

use bytes::Bytes;
use quinn::{ConnectionError, StoppedError, VarInt, WriteError};

use super::{
    SwqosIdentity, SwqosProvider, SwqosRegion, budget,
    check::{CheckedTransaction, check_transaction},
    error::{ConfigError, ConnectError, SendError, SwqosError, message_with_detail, peer_text},
    tls,
};
use crate::generated::swqos::{CONNECTIONS_PER_MINUTE_PER_IDENTITY, SERVER_NAME};

const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const DEFAULT_SEND_TIMEOUT: Duration = Duration::from_secs(2);
const HANDSHAKE_DONE_POLL: Duration = Duration::from_millis(1);
/// How long a failed re-open of a region is remembered: re-opens in that
/// time skip the region and keep its error instead of spending the
/// connection budget on it again.
const REOPEN_FAILURE_MEMORY: Duration = Duration::from_secs(1);
/// QUIC error code for the TLS `no_application_protocol` alert (`0x100 + 120`).
const NO_APPLICATION_PROTOCOL: u64 = 0x100 + 120;
/// QUIC error codes that carry a TLS alert (`0x100 + alert`).
const TLS_ALERTS: std::ops::RangeInclusive<u64> = 0x100..=0x1ff;

/// Configures and opens SWQoS Premium connections. Start with
/// [`Swqos::builder`].
#[derive(Clone)]
#[must_use]
pub struct SwqosBuilder {
    provider: SwqosProvider,
    identity: Option<SwqosIdentity>,
    regions: Vec<SwqosRegion>,
    nearest: Option<usize>,
    endpoints: HashMap<SwqosRegion, SocketAddr>,
    connect_timeout: Duration,
    send_timeout: Duration,
}

impl fmt::Debug for SwqosBuilder {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("SwqosBuilder")
            .field("provider", &self.provider)
            .field("identity", &self.identity)
            .field("regions", &self.regions)
            .field("nearest", &self.nearest)
            .field("endpoints", &self.endpoints)
            .finish_non_exhaustive()
    }
}

impl SwqosBuilder {
    /// Chooses the provider to connect to. The default is
    /// [`SwqosProvider::ErpcSwqos`], the only provider that can be chosen
    /// today.
    pub const fn provider(mut self, provider: SwqosProvider) -> Self {
        self.provider = provider;
        self
    }

    /// Uses `identity` to authenticate connections.
    pub fn identity(mut self, identity: SwqosIdentity) -> Self {
        self.identity = Some(identity);
        self
    }

    /// Reads the identity (a Solana keypair JSON array) from the file at
    /// `path`.
    pub fn identity_from_file(self, path: impl AsRef<Path>) -> Result<Self, SwqosError> {
        Ok(self.identity(SwqosIdentity::from_file(path)?))
    }

    /// Reads the identity (a Solana keypair JSON array) from the environment
    /// variable `name`.
    pub fn identity_from_env(self, name: &str) -> Result<Self, SwqosError> {
        Ok(self.identity(SwqosIdentity::from_env(name)?))
    }

    /// Connects to these regions, one connection each, and sends through the
    /// first live one in this order.
    pub fn regions(mut self, regions: impl IntoIterator<Item = SwqosRegion>) -> Self {
        self.regions = regions.into_iter().collect();
        self
    }

    /// Handshakes once with every candidate region and keeps the `count`
    /// with the shortest handshake, fastest first; the others are closed and
    /// the kept connections are used as they are.
    ///
    /// The candidates are the regions given to [`regions`](Self::regions), or
    /// every region in the data when none are given. Each candidate uses one
    /// unit of the identity's connection budget.
    ///
    /// This measures the round trip from this client to each entry, not how
    /// fast an entry reaches the current leader.
    pub const fn nearest(mut self, count: usize) -> Self {
        self.nearest = Some(count);
        self
    }

    /// Overrides the QUIC address for `region` (the default comes from the
    /// SDK data and can go stale when the provider moves an entry).
    pub fn endpoint(mut self, region: SwqosRegion, address: SocketAddr) -> Self {
        self.endpoints.insert(region, address);
        self
    }

    /// Time allowed for one handshake, until the entry confirms it or closes
    /// the connection (default 5 seconds).
    pub const fn connect_timeout(mut self, timeout: Duration) -> Self {
        self.connect_timeout = timeout;
        self
    }

    /// Time allowed for one send to get a stream and hand its bytes to QUIC
    /// (default 2 seconds).
    pub const fn send_timeout(mut self, timeout: Duration) -> Self {
        self.send_timeout = timeout;
        self
    }

    /// Opens the connections. Returns once every named region (or every
    /// kept `nearest` region) has confirmed the handshake.
    pub async fn connect(self) -> Result<Swqos, SwqosError> {
        let identity = self.identity.clone().ok_or(ConfigError::MissingIdentity)?;
        let candidates = if self.regions.is_empty() && self.nearest.is_some() {
            SwqosRegion::ALL.to_vec()
        } else {
            self.regions.clone()
        };
        if candidates.is_empty() {
            return Err(ConfigError::NoRegions.into());
        }
        for (index, region) in candidates.iter().enumerate() {
            if candidates[..index].contains(region) {
                return Err(ConfigError::DuplicateRegion { region: *region }.into());
            }
        }
        if let Some(count) = self.nearest {
            if count == 0 || count > candidates.len() {
                return Err(ConfigError::InvalidNearest {
                    requested: count,
                    available: candidates.len(),
                }
                .into());
            }
        }
        let crypto = tls::client_crypto(&identity)?;
        let mut targets = Vec::with_capacity(candidates.len());
        for region in &candidates {
            targets.push(Target {
                region: *region,
                address: self.address(*region)?,
                config: tls::client_config(&crypto)?,
            });
        }
        let inner = Inner {
            provider: self.provider,
            identity,
            connect_timeout: self.connect_timeout,
            send_timeout: self.send_timeout,
            warnings: Mutex::new(Vec::new()),
            reopen: tokio::sync::Mutex::new(()),
            last_reopen: Mutex::new(LastReopen::default()),
            slots: Vec::new(),
        };
        let attempts =
            futures_util::future::join_all(targets.iter().map(|target| inner.connect_one(target)))
                .await;
        let mut live = Vec::with_capacity(attempts.len());
        let mut first_error = None;
        for (target, attempt) in targets.into_iter().zip(attempts) {
            match attempt {
                Ok(connection) => live.push((target, connection)),
                Err(error) if self.nearest.is_some() => {
                    inner.warn(SwqosWarning::RegionUnavailable {
                        region: target.region,
                        reason: peer_text(&message_with_detail(&error)),
                    });
                    first_error.get_or_insert(error);
                }
                Err(error) => {
                    for (_, connection) in &live {
                        connection.close(b"connect failed");
                    }
                    return Err(error.into());
                }
            }
        }
        if let Some(count) = self.nearest {
            live.sort_by_key(|(_, connection)| connection.info.handshake);
            for (_, connection) in live.iter().skip(count) {
                connection.close(b"not among the nearest");
            }
            live.truncate(count);
            if live.is_empty() {
                return Err(first_error
                    .unwrap_or(ConnectError::Timeout {
                        region: candidates[0],
                        after: self.connect_timeout,
                    })
                    .into());
            }
        }
        let slots = live
            .into_iter()
            .map(|(target, connection)| Slot {
                target,
                live: Mutex::new(Some(connection)),
                reopen_failure: Mutex::new(None),
            })
            .collect();
        Ok(Swqos {
            inner: Arc::new(Inner { slots, ..inner }),
        })
    }

    fn address(&self, region: SwqosRegion) -> Result<SocketAddr, ConfigError> {
        if let Some(address) = self.endpoints.get(&region) {
            return Ok(*address);
        }
        let address = region.default_quic_address();
        address.parse().map_err(|_| ConfigError::InvalidAddress {
            region,
            address: address.to_owned(),
        })
    }
}

/// Connections to SWQoS Premium entries that send signed Solana
/// transactions.
///
/// Each region holds one QUIC connection, kept alive with a 1-second
/// keep-alive and a 30-second idle timeout. A transaction is one
/// unidirectional stream; [`send`](Self::send) returns once the bytes are
/// handed to QUIC and never resends on its own, to the same region or
/// another. Cloning shares the connections.
///
/// The SDK accepts signed transactions with or without a tip instruction.
/// Without a tip, the transaction is still sent to the leader's TPU over the
/// staked SWQoS connection. If it carries a tip that meets the conditions in
/// the [SWQoS Premium guide](https://erpc.global/en/doc/rpc/swqos-premium/)
/// and the slot's leader runs a block engine that SWQoS Premium is connected
/// to, the transaction is also sent to that block engine. In other slots, the
/// tip adds no delivery path.
#[derive(Clone)]
pub struct Swqos {
    inner: Arc<Inner>,
}

impl fmt::Debug for Swqos {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Swqos")
            .field("identity", &self.inner.identity)
            .field("connections", &self.connections())
            .finish_non_exhaustive()
    }
}

impl Swqos {
    /// The provider this client is connected to.
    #[must_use]
    pub fn provider(&self) -> SwqosProvider {
        self.inner.provider
    }

    /// Starts a builder with no identity, no regions, a 5-second connect
    /// timeout, and a 2-second send timeout.
    pub fn builder() -> SwqosBuilder {
        SwqosBuilder {
            provider: SwqosProvider::default(),
            identity: None,
            regions: Vec::new(),
            nearest: None,
            endpoints: HashMap::new(),
            connect_timeout: DEFAULT_CONNECT_TIMEOUT,
            send_timeout: DEFAULT_SEND_TIMEOUT,
        }
    }

    /// Checks `transaction` and writes it to one stream on the first open
    /// connection, in configured order. Closed connections are re-opened
    /// first, in that order and within the identity's connection budget,
    /// only when none is open. A send that waited for another send's re-open
    /// gets that re-open's error instead of re-opening again, and a region
    /// whose re-open failed, or was cut short because its send was dropped,
    /// is not tried again for one second. A refusal by the connection budget
    /// is not remembered.
    ///
    /// Returns once the bytes are handed to QUIC; use
    /// [`SendReceipt::acknowledged`] to wait until whoever answered the
    /// connection has acknowledged them, and the Solana client's
    /// `swqos_confirm` to read whether it landed.
    /// A failed send is never retried automatically.
    pub async fn send(&self, transaction: impl Into<Bytes>) -> Result<SendReceipt, SwqosError> {
        let bytes = transaction.into();
        let checked = check_transaction(&bytes)?;
        let (region, connection) = self.inner.usable_connection().await?;
        let deadline = tokio::time::Instant::now() + self.inner.send_timeout;
        let timeout = || SendError::Timeout {
            region,
            after: self.inner.send_timeout,
        };
        let lost = |error: &dyn fmt::Display| SendError::ConnectionLost {
            region,
            handed_off: false,
            detail: peer_text(&error.to_string()),
        };
        let mut stream = tokio::time::timeout_at(deadline, connection.open_uni())
            .await
            .map_err(|_| timeout())?
            .map_err(|error| lost(&error))?;
        tokio::time::timeout_at(deadline, stream.write_chunk(bytes))
            .await
            .map_err(|_| timeout())?
            .map_err(|error| write_failure(region, &error))?;
        stream.finish().map_err(|error| lost(&error))?;
        Ok(SendReceipt {
            transaction: checked,
            region,
            handed_off_at: SystemTime::now(),
            stream,
        })
    }

    /// The current connections, in send order.
    #[must_use]
    pub fn connections(&self) -> Vec<ConnectionInfo> {
        self.inner
            .slots
            .iter()
            .filter_map(|slot| {
                let live = slot.live.lock().unwrap_or_else(PoisonError::into_inner);
                live.as_ref().map(|live| {
                    let mut info = live.info.clone();
                    info.open = live.connection.close_reason().is_none();
                    info
                })
            })
            .collect()
    }

    /// Warnings recorded while connecting (for example a `nearest`
    /// candidate that could not be connected).
    #[must_use]
    pub fn warnings(&self) -> Vec<SwqosWarning> {
        self.inner
            .warnings
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// The identity public key in base58.
    #[must_use]
    pub fn identity(&self) -> String {
        self.inner.identity.public_key()
    }

    /// Closes every connection and waits briefly for the close to be sent.
    pub async fn close(&self) {
        let mut endpoints = Vec::new();
        for slot in &self.inner.slots {
            if let Some(live) = slot
                .live
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take()
            {
                live.close(b"closed by client");
                endpoints.push(live.endpoint);
            }
        }
        for endpoint in endpoints {
            let _ = tokio::time::timeout(Duration::from_millis(500), endpoint.wait_idle()).await;
        }
    }
}

/// A connection's details.
#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub struct ConnectionInfo {
    /// Region.
    pub region: SwqosRegion,
    /// Entry address.
    pub address: SocketAddr,
    /// Time from the first packet until the entry confirmed the handshake.
    pub handshake: Duration,
    /// Round-trip estimate when the handshake completed.
    pub rtt: Duration,
    /// The public key of the certificate the entry presented, in base58,
    /// when readable. Reported for diagnostics only: the SDK does not compare
    /// it with any expected key, because the provider does not keep it
    /// stable.
    pub server_identity: Option<String>,
    /// Whether the connection is still open.
    pub open: bool,
}

/// Something worth knowing that did not stop the connection.
#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum SwqosWarning {
    /// A `nearest` candidate could not be connected.
    RegionUnavailable {
        /// Region.
        region: SwqosRegion,
        /// Why.
        reason: String,
    },
}

/// What [`Swqos::send`] handed to QUIC.
pub struct SendReceipt {
    transaction: CheckedTransaction,
    region: SwqosRegion,
    handed_off_at: SystemTime,
    stream: quinn::SendStream,
}

impl fmt::Debug for SendReceipt {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("SendReceipt")
            .field("signature", &self.signature())
            .field("region", &self.region)
            .field("size", &self.size())
            .field("handed_off_at", &self.handed_off_at)
            .finish_non_exhaustive()
    }
}

impl SendReceipt {
    /// The first signature (the transaction id) in base58.
    #[must_use]
    pub fn signature(&self) -> String {
        self.transaction.signature()
    }

    /// The region the stream was written to.
    #[must_use]
    pub const fn region(&self) -> SwqosRegion {
        self.region
    }

    /// Bytes written.
    #[must_use]
    pub const fn size(&self) -> usize {
        self.transaction.size()
    }

    /// When the bytes were handed to QUIC.
    #[must_use]
    pub const fn handed_off_at(&self) -> SystemTime {
        self.handed_off_at
    }

    /// What the pre-send check read.
    #[must_use]
    pub const fn transaction(&self) -> &CheckedTransaction {
        &self.transaction
    }

    /// Waits until the QUIC stack of whoever answered the connection has
    /// acknowledged every byte. It does not show that the provider's entry
    /// received or forwarded the transaction, or that the transaction landed.
    /// This costs about one round trip plus the peer's ACK delay.
    pub async fn acknowledged(&self) -> Result<(), SwqosError> {
        stopped_outcome(self.region, self.stream.stopped().await).map_err(Into::into)
    }
}

/// A failed stream write as the send error `send` returns.
fn write_failure(region: SwqosRegion, error: &WriteError) -> SendError {
    match error {
        WriteError::Stopped(code) => SendError::StreamStopped {
            region,
            code: code.into_inner(),
        },
        other => SendError::ConnectionLost {
            region,
            handed_off: false,
            detail: peer_text(&other.to_string()),
        },
    }
}

/// What `quinn::SendStream::stopped` returned, as `acknowledged` reports it.
fn stopped_outcome(
    region: SwqosRegion,
    stopped: Result<Option<VarInt>, StoppedError>,
) -> Result<(), SendError> {
    match stopped {
        Ok(None) => Ok(()),
        Ok(Some(code)) => Err(SendError::StreamStopped {
            region,
            code: code.into_inner(),
        }),
        Err(error) => Err(SendError::ConnectionLost {
            region,
            handed_off: true,
            detail: peer_text(&match error {
                StoppedError::ConnectionLost(error) => error.to_string(),
                other @ StoppedError::ZeroRttRejected => other.to_string(),
            }),
        }),
    }
}

struct Inner {
    provider: SwqosProvider,
    identity: SwqosIdentity,
    connect_timeout: Duration,
    send_timeout: Duration,
    warnings: Mutex<Vec<SwqosWarning>>,
    /// Held while closed connections are re-opened, so concurrent sends do
    /// not each spend the connection budget.
    reopen: tokio::sync::Mutex<()>,
    /// The latest finished re-open, whose error the sends that waited for it
    /// return.
    last_reopen: Mutex<LastReopen>,
    slots: Vec<Slot>,
}

/// The latest finished re-open of the closed connections.
#[derive(Default)]
struct LastReopen {
    /// Re-opens finished so far.
    finished: u64,
    /// The error it returned; `None` when it opened a connection or the
    /// connection budget refused it.
    failure: Option<ConnectError>,
}

impl LastReopen {
    /// Counts a finished re-open and keeps the error it returned, unless the
    /// connection budget refused it.
    fn record(&mut self, error: Option<&ConnectError>) {
        self.finished += 1;
        self.failure = error
            .filter(|error| !matches!(error, ConnectError::ConnectBudgetExhausted { .. }))
            .cloned();
    }

    /// The error a send that saw `seen` re-opens finished gets instead of
    /// re-opening: the kept error of a re-open that finished since.
    fn failure_since(&self, seen: u64) -> Option<ConnectError> {
        self.failure.clone().filter(|_| self.finished != seen)
    }
}

/// Where and how one region connects.
struct Target {
    region: SwqosRegion,
    address: SocketAddr,
    config: quinn::ClientConfig,
}

struct Slot {
    target: Target,
    live: Mutex<Option<Live>>,
    /// When the last re-open of this region failed, and how.
    reopen_failure: Mutex<Option<(Instant, ConnectError)>>,
}

/// A re-open of one region in progress. Dropped before
/// [`ReopenAttempt::finish`], as when the send that runs it is dropped, it
/// keeps [`ConnectError::ReopenCancelled`] as the region's failure, so the
/// connection budget the attempt spent is not spent on the region again
/// within [`REOPEN_FAILURE_MEMORY`].
struct ReopenAttempt<'a> {
    slot: &'a Slot,
    finished: bool,
}

impl<'a> ReopenAttempt<'a> {
    const fn start(slot: &'a Slot) -> Self {
        Self {
            slot,
            finished: false,
        }
    }

    fn finish(mut self) {
        self.finished = true;
    }
}

impl Drop for ReopenAttempt<'_> {
    fn drop(&mut self) {
        if !self.finished {
            let cancelled = ConnectError::ReopenCancelled {
                region: self.slot.target.region,
            };
            *self
                .slot
                .reopen_failure
                .lock()
                .unwrap_or_else(PoisonError::into_inner) = Some((Instant::now(), cancelled));
        }
    }
}

#[derive(Clone)]
struct Live {
    endpoint: quinn::Endpoint,
    connection: quinn::Connection,
    info: ConnectionInfo,
}

impl Live {
    fn close(&self, reason: &[u8]) {
        self.connection.close(0_u8.into(), reason);
    }
}

impl Inner {
    fn warn(&self, warning: SwqosWarning) {
        self.warnings
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(warning);
    }

    /// The first open connection in send order. Only when none is open are
    /// the closed ones re-opened. A send that waited while another re-open
    /// finished and failed returns its error without re-opening.
    async fn usable_connection(&self) -> Result<(SwqosRegion, quinn::Connection), ConnectError> {
        let seen = self.last_reopen().finished;
        if let Some(open) = self.first_open() {
            return Ok(open);
        }
        let _reopening = self.reopen.lock().await;
        if let Some(open) = self.first_open() {
            return Ok(open);
        }
        let waited_for = self.last_reopen().failure_since(seen);
        if let Some(error) = waited_for {
            return Err(error);
        }
        let reopened = self.reopen_closed().await;
        self.last_reopen().record(reopened.as_ref().err());
        reopened
    }

    fn last_reopen(&self) -> std::sync::MutexGuard<'_, LastReopen> {
        self.last_reopen
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Re-opens the closed connections in send order, within the connection
    /// budget, until one opens. A region whose re-open failed within
    /// [`REOPEN_FAILURE_MEMORY`] is skipped and its error kept; a refusal by
    /// the connection budget is not kept, and a re-open dropped before it
    /// finishes is kept as [`ConnectError::ReopenCancelled`].
    async fn reopen_closed(&self) -> Result<(SwqosRegion, quinn::Connection), ConnectError> {
        let mut first_error = None;
        for slot in &self.slots {
            if let Some(error) = slot.recent_reopen_failure() {
                first_error.get_or_insert(error);
                continue;
            }
            let attempt = ReopenAttempt::start(slot);
            let reopened = self.connect_one(&slot.target).await;
            attempt.finish();
            let mut failure = slot
                .reopen_failure
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            match reopened {
                Ok(live) => {
                    *failure = None;
                    let connection = live.connection.clone();
                    *slot.live.lock().unwrap_or_else(PoisonError::into_inner) = Some(live);
                    return Ok((slot.target.region, connection));
                }
                Err(error) => {
                    if !matches!(error, ConnectError::ConnectBudgetExhausted { .. }) {
                        *failure = Some((Instant::now(), error.clone()));
                    }
                    first_error.get_or_insert(error);
                }
            }
        }
        Err(first_error.unwrap_or(ConnectError::ConnectBudgetExhausted {
            retry_after: Duration::ZERO,
        }))
    }

    fn first_open(&self) -> Option<(SwqosRegion, quinn::Connection)> {
        self.slots.iter().find_map(|slot| {
            slot.open_connection()
                .map(|connection| (slot.target.region, connection))
        })
    }

    async fn connect_one(&self, target: &Target) -> Result<Live, ConnectError> {
        let (region, address) = (target.region, target.address);
        let failed = |error: ConnectionError| self.classify(region, error);
        budget::take(
            self.identity.public_key_bytes(),
            CONNECTIONS_PER_MINUTE_PER_IDENTITY,
        )
        .map_err(|retry_after| ConnectError::ConnectBudgetExhausted { retry_after })?;
        let unreachable = |detail: String| ConnectError::Unreachable { region, detail };
        let bind: SocketAddr = if address.is_ipv6() {
            (std::net::Ipv6Addr::UNSPECIFIED, 0).into()
        } else {
            (std::net::Ipv4Addr::UNSPECIFIED, 0).into()
        };
        let endpoint =
            quinn::Endpoint::client(bind).map_err(|error| unreachable(error.to_string()))?;
        let started = Instant::now();
        let deadline = tokio::time::Instant::now() + self.connect_timeout;
        let timeout = ConnectError::Timeout {
            region,
            after: self.connect_timeout,
        };
        let connecting = endpoint
            .connect_with(target.config.clone(), address, SERVER_NAME)
            .map_err(|error| unreachable(error.to_string()))?;
        let connection = match tokio::time::timeout_at(deadline, connecting).await {
            Err(_) => return Err(timeout),
            Ok(Err(error)) => return Err(failed(error)),
            Ok(Ok(connection)) => connection,
        };
        // A completed `connect` does not mean the entry accepted the identity:
        // it may still close the connection about one round trip later.
        // Accepted means the entry sent HANDSHAKE_DONE before closing.
        let confirmed = async {
            while connection.stats().frame_rx.handshake_done == 0 {
                tokio::time::sleep(HANDSHAKE_DONE_POLL).await;
            }
        };
        tokio::select! {
            error = connection.closed() => return Err(failed(error)),
            () = confirmed => {}
            () = tokio::time::sleep_until(deadline) => {
                connection.close(0_u8.into(), b"handshake timeout");
                return Err(timeout);
            }
        }
        if let Some(error) = connection.close_reason() {
            return Err(failed(error));
        }
        let handshake = started.elapsed();
        let info = ConnectionInfo {
            region,
            address,
            handshake,
            rtt: connection.rtt(),
            server_identity: tls::peer_public_key(&connection)
                .map(|key| crate::bridge::encode_base58(&key)),
            open: true,
        };
        Ok(Live {
            endpoint,
            connection,
            info,
        })
    }

    /// Sorts a close into a typed error: the application-protocol alert, a
    /// TLS failure raised by this client, an allowlist reason, then
    /// everything else with its code and reason.
    fn classify(&self, region: SwqosRegion, error: ConnectionError) -> ConnectError {
        let (code, reason, raised_here) = match error {
            ConnectionError::ConnectionClosed(close) => (
                u64::from(close.error_code),
                String::from_utf8_lossy(&close.reason).into_owned(),
                false,
            ),
            ConnectionError::TransportError(error) => (u64::from(error.code), error.reason, true),
            ConnectionError::ApplicationClosed(close) => (
                close.error_code.into_inner(),
                String::from_utf8_lossy(&close.reason).into_owned(),
                false,
            ),
            ConnectionError::TimedOut => {
                return ConnectError::Timeout {
                    region,
                    after: self.connect_timeout,
                };
            }
            other => {
                return ConnectError::Unreachable {
                    region,
                    detail: peer_text(&other.to_string()),
                };
            }
        };
        if code == NO_APPLICATION_PROTOCOL {
            return ConnectError::AlpnMismatch { region };
        }
        let lowered = reason.to_ascii_lowercase();
        let reason = peer_text(&reason);
        if raised_here && TLS_ALERTS.contains(&code) {
            return ConnectError::ServerAuthenticationFailed { region, reason };
        }
        if lowered.contains("whitelist") || lowered.contains("allowlist") {
            return ConnectError::NotAllowlisted {
                region,
                identity: self.identity.public_key(),
                reason,
            };
        }
        ConnectError::Rejected {
            region,
            code,
            reason,
        }
    }
}

impl Slot {
    fn recent_reopen_failure(&self) -> Option<ConnectError> {
        self.reopen_failure
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .filter(|(failed_at, _)| failed_at.elapsed() < REOPEN_FAILURE_MEMORY)
            .map(|(_, error)| error.clone())
    }

    fn open_connection(&self) -> Option<quinn::Connection> {
        let live = self.live.lock().unwrap_or_else(PoisonError::into_inner);
        live.as_ref()
            .filter(|live| live.connection.close_reason().is_none())
            .map(|live| live.connection.clone())
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use quinn::{VarInt, WriteError};

    use super::{ConnectError, LastReopen, SendError, SwqosRegion, stopped_outcome, write_failure};

    #[test]
    fn a_waiting_send_gets_a_failed_reopen_but_not_a_budget_refusal() {
        let mut last = LastReopen::default();
        let seen = last.finished;
        last.record(Some(&ConnectError::Timeout {
            region: SwqosRegion::Ny,
            after: Duration::from_secs(2),
        }));
        assert!(matches!(
            last.failure_since(seen),
            Some(ConnectError::Timeout {
                region: SwqosRegion::Ny,
                ..
            })
        ));
        // A send that started after that re-open finished re-opens itself.
        assert!(last.failure_since(last.finished).is_none());

        let seen = last.finished;
        last.record(Some(&ConnectError::ConnectBudgetExhausted {
            retry_after: Duration::from_secs(5),
        }));
        assert!(last.failure_since(seen).is_none());

        let seen = last.finished;
        last.record(Some(&ConnectError::Timeout {
            region: SwqosRegion::Ny,
            after: Duration::from_secs(2),
        }));
        let failed = last.finished;
        last.record(None);
        assert!(last.failure_since(seen).is_none());
        assert!(last.failure_since(failed).is_none());
    }

    #[test]
    fn a_stop_from_the_entry_is_reported_as_stream_stopped_with_its_code() {
        let code = VarInt::from_u32(9);
        assert!(matches!(
            stopped_outcome(SwqosRegion::Ny, Ok(Some(code))),
            Err(SendError::StreamStopped {
                region: SwqosRegion::Ny,
                code: 9
            })
        ));
        assert!(matches!(
            write_failure(SwqosRegion::Ny, &WriteError::Stopped(code)),
            SendError::StreamStopped {
                region: SwqosRegion::Ny,
                code: 9
            }
        ));
        assert!(stopped_outcome(SwqosRegion::Ny, Ok(None)).is_ok());
        assert!(matches!(
            write_failure(SwqosRegion::Ny, &WriteError::ClosedStream),
            SendError::ConnectionLost {
                handed_off: false,
                ..
            }
        ));
    }
}
