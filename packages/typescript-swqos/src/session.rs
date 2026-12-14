//! Connections, sends and receipts.

use std::{
    collections::HashMap,
    net::SocketAddr,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use erpc_sdk::swqos::{
    self, ConfigError, ConnectionInfo, SendReceipt, Swqos, SwqosBuilder, SwqosError, SwqosProvider,
    SwqosRegion, SwqosWarning,
};
use napi::{Either, bindgen_prelude::Buffer};
use napi_derive::napi;

use crate::{
    Failure,
    identity::NativeIdentity,
    outcome::{Checked, CheckedDetails, Done},
};

/// The options `Swqos.connect` passes down. Absent fields keep the Rust
/// builder's defaults.
#[napi(object)]
pub struct ConnectOptions {
    pub regions: Option<Vec<String>>,
    pub nearest: Option<u32>,
    pub endpoints: Option<HashMap<String, String>>,
    pub connect_timeout_ms: Option<u32>,
    pub send_timeout_ms: Option<u32>,
    pub provider: Option<String>,
}

fn region_named(name: &str) -> Result<SwqosRegion, Box<Failure>> {
    SwqosRegion::ALL
        .into_iter()
        .find(|region| region.as_str() == name)
        .ok_or_else(|| {
            Box::new(Failure::invalid_option(
                format!("{name:?} is not an SWQoS region"),
                "Use one of the names in SWQOS_REGIONS.",
            ))
        })
}

fn configure(
    identity: &NativeIdentity,
    options: ConnectOptions,
) -> Result<SwqosBuilder, Box<Failure>> {
    let mut builder = Swqos::builder().identity(identity.inner.clone());
    if let Some(name) = options.provider {
        if name != SwqosProvider::ErpcSwqos.as_str() {
            return Err(Box::new(Failure::invalid_option(
                format!("{name:?} is not an SWQoS provider"),
                "Use one of the names in SWQOS_PROVIDERS, or leave the provider out.",
            )));
        }
        builder = builder.provider(SwqosProvider::ErpcSwqos);
    }
    if let Some(names) = options.regions {
        let regions = names
            .iter()
            .map(|name| region_named(name))
            .collect::<Result<Vec<_>, _>>()?;
        builder = builder.regions(regions);
    }
    if let Some(count) = options.nearest {
        builder = builder.nearest(count as usize);
    }
    if let Some(endpoints) = options.endpoints {
        let mut endpoints: Vec<_> = endpoints.into_iter().collect();
        endpoints.sort();
        for (name, address) in endpoints {
            let region = region_named(&name)?;
            let parsed: SocketAddr = address.parse().map_err(|_| {
                Box::new(Failure::from(&SwqosError::from(
                    ConfigError::InvalidAddress {
                        region,
                        address: address.clone(),
                    },
                )))
            })?;
            builder = builder.endpoint(region, parsed);
        }
    }
    if let Some(ms) = options.connect_timeout_ms {
        builder = builder.connect_timeout(Duration::from_millis(u64::from(ms)));
    }
    if let Some(ms) = options.send_timeout_ms {
        builder = builder.send_timeout(Duration::from_millis(u64::from(ms)));
    }
    Ok(builder)
}

/// `{ ok: true, client }`.
#[napi(object, object_from_js = false)]
pub struct Connected {
    pub ok: bool,
    pub client: NativeSwqos,
}

#[napi]
impl NativeIdentity {
    /// Opens the connections.
    #[napi]
    pub async fn connect(&self, options: ConnectOptions) -> Either<Connected, Failure> {
        let builder = match configure(self, options) {
            Ok(builder) => builder,
            Err(failure) => return Either::B(*failure),
        };
        match builder.connect().await {
            Ok(inner) => Either::A(Connected {
                ok: true,
                client: NativeSwqos { inner },
            }),
            Err(error) => Either::B(Failure::from(&error)),
        }
    }
}

/// One connection's details.
#[napi(object)]
pub struct ConnectionDetails {
    pub region: String,
    pub address: String,
    pub handshake_ms: f64,
    pub rtt_ms: f64,
    pub server_identity: Option<String>,
    pub open: bool,
}

impl From<ConnectionInfo> for ConnectionDetails {
    fn from(info: ConnectionInfo) -> Self {
        Self {
            region: info.region.as_str().to_owned(),
            address: info.address.to_string(),
            handshake_ms: info.handshake.as_secs_f64() * 1000.0,
            rtt_ms: info.rtt.as_secs_f64() * 1000.0,
            server_identity: info.server_identity,
            open: info.open,
        }
    }
}

/// A warning recorded while connecting.
#[napi(object)]
pub struct WarningDetails {
    pub kind: String,
    pub region: Option<String>,
    pub reason: Option<String>,
}

impl From<SwqosWarning> for WarningDetails {
    fn from(warning: SwqosWarning) -> Self {
        match warning {
            SwqosWarning::RegionUnavailable { region, reason } => Self {
                kind: "region_unavailable".to_owned(),
                region: Some(region.as_str().to_owned()),
                reason: Some(reason),
            },
            other => Self {
                kind: "unknown".to_owned(),
                region: None,
                reason: Some(format!("{other:?}")),
            },
        }
    }
}

/// The connected client.
#[napi]
pub struct NativeSwqos {
    inner: Swqos,
}

/// `{ ok: true, receipt }`.
#[napi(object, object_from_js = false)]
pub struct Sent {
    pub ok: bool,
    pub receipt: NativeReceipt,
}

#[napi]
impl NativeSwqos {
    /// The identity public key in base58.
    #[napi(getter)]
    #[must_use]
    pub fn identity(&self) -> String {
        self.inner.identity()
    }

    /// The provider name.
    #[napi(getter)]
    #[must_use]
    pub fn provider(&self) -> String {
        self.inner.provider().as_str().to_owned()
    }

    #[napi]
    #[must_use]
    pub fn connections(&self) -> Vec<ConnectionDetails> {
        self.inner
            .connections()
            .into_iter()
            .map(Into::into)
            .collect()
    }

    #[napi]
    #[must_use]
    pub fn warnings(&self) -> Vec<WarningDetails> {
        self.inner.warnings().into_iter().map(Into::into).collect()
    }

    /// Checks `bytes` and writes them to one stream.
    #[napi]
    pub async fn send(&self, bytes: Buffer) -> Either<Sent, Failure> {
        let bytes = bytes.to_vec();
        match self.inner.send(bytes).await {
            Ok(inner) => Either::A(Sent {
                ok: true,
                receipt: NativeReceipt { inner },
            }),
            Err(error) => Either::B(Failure::from(&error)),
        }
    }

    #[napi]
    pub async fn close(&self) {
        self.inner.close().await;
    }
}

/// What a send handed to QUIC.
#[napi]
pub struct NativeReceipt {
    inner: SendReceipt,
}

#[napi]
impl NativeReceipt {
    #[napi(getter)]
    #[must_use]
    pub fn signature(&self) -> String {
        self.inner.signature()
    }

    #[napi(getter)]
    #[must_use]
    pub fn region(&self) -> String {
        self.inner.region().as_str().to_owned()
    }

    #[napi(getter)]
    #[must_use]
    pub fn size(&self) -> u32 {
        u32::try_from(self.inner.size()).unwrap_or(u32::MAX)
    }

    /// Milliseconds since the Unix epoch.
    #[napi(getter)]
    #[must_use]
    pub fn handed_off_at_ms(&self) -> f64 {
        self.inner
            .handed_off_at()
            .duration_since(UNIX_EPOCH)
            .or_else(|_| SystemTime::now().duration_since(UNIX_EPOCH))
            .map_or(0.0, |elapsed| elapsed.as_secs_f64() * 1000.0)
    }

    #[napi(getter)]
    #[must_use]
    pub fn transaction(&self) -> CheckedDetails {
        CheckedDetails::from(self.inner.transaction())
    }

    /// Waits until the peer's QUIC stack has acknowledged every byte.
    #[napi]
    pub async fn acknowledged(&self) -> Either<Done, Failure> {
        match self.inner.acknowledged().await {
            Ok(()) => Either::A(Done { ok: true }),
            Err(error) => Either::B(Failure::from(&error)),
        }
    }
}

/// The pre-send check on its own.
#[napi]
#[must_use]
pub fn check_transaction(bytes: Buffer) -> Either<Checked, Failure> {
    match swqos::check_transaction(&bytes) {
        Ok(checked) => Either::A(Checked {
            ok: true,
            transaction: CheckedDetails::from(&checked),
        }),
        Err(error) => Either::B(Failure::from(&SwqosError::from(error))),
    }
}

/// The client certificate DER for a 32-byte public key; `None` for any other
/// length.
#[napi]
#[must_use]
pub fn client_certificate_der(public_key: Buffer) -> Option<Buffer> {
    let key = <[u8; 32]>::try_from(&public_key[..]).ok()?;
    Some(swqos::client_certificate_der(&key).into())
}

/// The Ed25519 public key inside a certificate, or `None`.
#[napi]
#[must_use]
pub fn certificate_public_key(certificate: Buffer) -> Option<Buffer> {
    swqos::certificate_public_key(&certificate).map(|key| Buffer::from(key.to_vec()))
}
