//! Connections and sends.

mod builder;
mod connect;
mod reopen;
mod send;
#[cfg(test)]
mod tests;

use std::{
    fmt,
    net::SocketAddr,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use self::reopen::LastReopen;
use super::{SwqosIdentity, SwqosProvider, SwqosRegion, error::ConnectError};

pub use builder::SwqosBuilder;
pub use send::SendReceipt;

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
}
