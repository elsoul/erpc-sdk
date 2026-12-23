//! Configuring and opening the connections.

use std::{
    collections::HashMap,
    fmt,
    net::SocketAddr,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

use super::{Inner, Slot, Swqos, SwqosWarning, Target, reopen::LastReopen};
use crate::swqos::{
    SwqosIdentity, SwqosProvider, SwqosRegion,
    error::{ConfigError, ConnectError, SwqosError, message_with_detail, peer_text},
    tls,
};

const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const DEFAULT_SEND_TIMEOUT: Duration = Duration::from_secs(2);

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

impl Swqos {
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
}
