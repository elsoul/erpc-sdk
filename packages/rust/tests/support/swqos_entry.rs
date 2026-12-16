//! A local stand-in for an SWQoS Premium QUIC entry.
//!
//! It copies the entry behaviour recorded in `registry/swqos.json` (transport
//! parameters, ALPN, mandatory client certificate) and rejects an unregistered
//! key from the client-certificate check, which rustls sends as a TLS alert
//! with the reason text the real entries use. It records every connection and
//! the bytes of every stream it receives, and can be told to drop every
//! datagram that reaches it or to reject every identity until told to stop.
#![allow(clippy::doc_markdown)]

use std::{
    collections::hash_map::RandomState,
    hash::BuildHasher,
    io::IoSliceMut,
    net::SocketAddr,
    pin::Pin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    task::{Context, Poll, ready},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use erpc_sdk::swqos::{SwqosIdentity, client_certificate_der};
use quinn::{
    AsyncUdpSocket, Runtime as _, UdpPoller,
    udp::{RecvMeta, Transmit},
};
use rustls::{
    DigitallySignedStruct, DistinguishedName, SignatureScheme,
    client::danger::HandshakeSignatureValid,
    crypto::CryptoProvider,
    pki_types::{CertificateDer, PrivateKeyDer, UnixTime},
    server::{
        ClientHello, ResolvesServerCert,
        danger::{ClientCertVerified, ClientCertVerifier},
    },
    sign::CertifiedKey,
};
use sha2::{Digest, Sha256};

const PKCS8_PREFIX: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];

/// A fresh random seed for a test identity (never written to a file).
pub fn random_seed() -> [u8; 32] {
    static COUNTER: AtomicUsize = AtomicUsize::new(0);
    let mut hasher = Sha256::new();
    hasher.update(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
            .to_le_bytes(),
    );
    hasher.update(COUNTER.fetch_add(1, Ordering::Relaxed).to_le_bytes());
    hasher.update(
        RandomState::new()
            .hash_one(std::thread::current().id())
            .to_le_bytes(),
    );
    hasher.finalize().into()
}

/// A fresh random identity.
pub fn random_identity() -> SwqosIdentity {
    SwqosIdentity::from_seed(&random_seed())
}

/// How the stand-in behaves.
#[derive(Clone)]
pub struct EntryOptions {
    /// Keys accepted; `None` accepts every key.
    pub allowlist: Option<Vec<[u8; 32]>>,
    /// ALPN the entry speaks.
    pub alpn: Vec<u8>,
    /// Concurrent unidirectional streams it allows.
    pub max_uni_streams: u32,
    /// Time the client-certificate check takes.
    pub verify_delay: Duration,
    /// Reject every client certificate with this reason.
    pub reject_reason: Option<String>,
    /// Present a certificate for this public key while signing the
    /// handshake with the entry's own key.
    pub certificate_key: Option<[u8; 32]>,
}

impl Default for EntryOptions {
    fn default() -> Self {
        Self {
            allowlist: None,
            alpn: erpc_sdk::swqos::ALPN.to_vec(),
            max_uni_streams: 256,
            verify_delay: Duration::ZERO,
            reject_reason: None,
            certificate_key: None,
        }
    }
}

#[derive(Default)]
struct Record {
    client_certificate_checks: AtomicUsize,
    connections: AtomicUsize,
    closed: AtomicUsize,
    streams: Mutex<Vec<Vec<u8>>>,
    server_names: Mutex<Vec<String>>,
}

/// A running stand-in entry. Dropping it stops the entry.
pub struct FakeEntry {
    address: SocketAddr,
    identity: SwqosIdentity,
    record: Arc<Record>,
    dropping: Arc<AtomicBool>,
    rejecting: Arc<AtomicBool>,
    close_all: tokio::sync::watch::Sender<u64>,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl FakeEntry {
    /// Starts an entry on a loopback port in its own thread and runtime.
    pub fn start(options: EntryOptions) -> Self {
        let seed = random_seed();
        let identity = SwqosIdentity::from_seed(&seed);
        let record = Arc::new(Record::default());
        let rejecting = Arc::new(AtomicBool::new(false));
        let config = server_config(
            &seed,
            &identity,
            options,
            Arc::clone(&record),
            Arc::clone(&rejecting),
        );
        let dropping = Arc::new(AtomicBool::new(false));
        let (close_all, close_signal) = tokio::sync::watch::channel(0_u64);
        let (stop, stop_signal) = tokio::sync::oneshot::channel();
        let (ready, ready_signal) = std::sync::mpsc::channel();
        let thread_record = Arc::clone(&record);
        let thread_dropping = Arc::clone(&dropping);
        let thread = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(serve(
                config,
                thread_record,
                thread_dropping,
                close_signal,
                stop_signal,
                ready,
            ));
        });
        let address = ready_signal.recv().unwrap();
        Self {
            address,
            identity,
            record,
            dropping,
            rejecting,
            close_all,
            stop: Some(stop),
            thread: Some(thread),
        }
    }

    pub fn address(&self) -> SocketAddr {
        self.address
    }

    /// The entry's server identity in base58.
    pub fn server_identity(&self) -> String {
        self.identity.public_key()
    }

    /// Times the entry checked a client certificate (a resumed TLS session
    /// skips the check).
    pub fn client_certificate_checks(&self) -> usize {
        self.record.client_certificate_checks.load(Ordering::SeqCst)
    }

    /// Connections whose handshake the entry completed.
    pub fn connections(&self) -> usize {
        self.record.connections.load(Ordering::SeqCst)
    }

    /// Completed connections that have since closed.
    pub fn closed(&self) -> usize {
        self.record.closed.load(Ordering::SeqCst)
    }

    /// Bytes of every stream received, in arrival order.
    pub fn streams(&self) -> Vec<Vec<u8>> {
        self.record.streams.lock().unwrap().clone()
    }

    /// TLS server names the clients asked for.
    pub fn server_names(&self) -> Vec<String> {
        self.record.server_names.lock().unwrap().clone()
    }

    /// Closes every open connection from the entry side.
    pub fn close_all_connections(&self) {
        self.close_all.send_modify(|generation| *generation += 1);
    }

    /// Drops every datagram that reaches the entry from now on, before its
    /// QUIC stack reads it: nothing sent after this call is acknowledged.
    pub fn drop_incoming_datagrams(&self) {
        self.dropping.store(true, Ordering::SeqCst);
    }

    /// Rejects every client certificate from now on, as an unregistered
    /// identity.
    pub fn reject_every_identity(&self) {
        self.rejecting.store(true, Ordering::SeqCst);
    }

    /// Undoes [`reject_every_identity`](Self::reject_every_identity).
    pub fn stop_rejecting_identities(&self) {
        self.rejecting.store(false, Ordering::SeqCst);
    }

    /// Waits until `condition` holds, for at most `limit`.
    pub async fn wait_until(&self, limit: Duration, condition: impl Fn(&Self) -> bool) -> bool {
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            if condition(self) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        condition(self)
    }
}

impl Drop for FakeEntry {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

async fn serve(
    config: quinn::ServerConfig,
    record: Arc<Record>,
    dropping: Arc<AtomicBool>,
    close_signal: tokio::sync::watch::Receiver<u64>,
    mut stop_signal: tokio::sync::oneshot::Receiver<()>,
    ready: std::sync::mpsc::Sender<SocketAddr>,
) {
    let runtime = Arc::new(quinn::TokioRuntime);
    let socket = std::net::UdpSocket::bind(("127.0.0.1", 0)).unwrap();
    let socket = Arc::new(DroppingSocket {
        inner: runtime.wrap_udp_socket(socket).unwrap(),
        dropping,
    });
    let endpoint = quinn::Endpoint::new_with_abstract_socket(
        quinn::EndpointConfig::default(),
        Some(config),
        socket,
        runtime,
    )
    .unwrap();
    ready.send(endpoint.local_addr().unwrap()).unwrap();
    loop {
        tokio::select! {
            _ = &mut stop_signal => break,
            incoming = endpoint.accept() => {
                let Some(incoming) = incoming else { break };
                // Marked before the handshake: the client can finish it and ask
                // for a close before `handle` resumes.
                let mut close_signal = close_signal.clone();
                close_signal.mark_unchanged();
                tokio::spawn(handle(incoming, Arc::clone(&record), close_signal));
            }
        }
    }
    endpoint.close(0_u8.into(), b"entry stopped");
}

async fn handle(
    incoming: quinn::Incoming,
    record: Arc<Record>,
    mut close_signal: tokio::sync::watch::Receiver<u64>,
) {
    let Ok(connection) = incoming.await else {
        return;
    };
    record.connections.fetch_add(1, Ordering::SeqCst);
    if let Some(data) = connection
        .handshake_data()
        .and_then(|data| data.downcast::<quinn::crypto::rustls::HandshakeData>().ok())
    {
        record
            .server_names
            .lock()
            .unwrap()
            .push(data.server_name.unwrap_or_default());
    }
    loop {
        tokio::select! {
            _ = close_signal.changed() => {
                connection.close(7_u8.into(), b"entry closed the connection");
                break;
            }
            stream = connection.accept_uni() => {
                let Ok(mut stream) = stream else { break };
                if let Ok(bytes) = stream.read_to_end(64 * 1024).await {
                    record.streams.lock().unwrap().push(bytes);
                }
            }
        }
    }
    connection.closed().await;
    record.closed.fetch_add(1, Ordering::SeqCst);
}

/// The entry's UDP socket; while `dropping` is set, every datagram it
/// receives is discarded before the QUIC stack sees it.
#[derive(Debug)]
struct DroppingSocket {
    inner: Arc<dyn AsyncUdpSocket>,
    dropping: Arc<AtomicBool>,
}

impl AsyncUdpSocket for DroppingSocket {
    fn create_io_poller(self: Arc<Self>) -> Pin<Box<dyn UdpPoller>> {
        Arc::clone(&self.inner).create_io_poller()
    }

    fn try_send(&self, transmit: &Transmit) -> std::io::Result<()> {
        self.inner.try_send(transmit)
    }

    fn poll_recv(
        &self,
        cx: &mut Context,
        bufs: &mut [IoSliceMut<'_>],
        meta: &mut [RecvMeta],
    ) -> Poll<std::io::Result<usize>> {
        loop {
            let count = ready!(self.inner.poll_recv(cx, bufs, meta))?;
            if !self.dropping.load(Ordering::SeqCst) {
                return Poll::Ready(Ok(count));
            }
        }
    }

    fn local_addr(&self) -> std::io::Result<SocketAddr> {
        self.inner.local_addr()
    }

    fn max_transmit_segments(&self) -> usize {
        self.inner.max_transmit_segments()
    }

    fn max_receive_segments(&self) -> usize {
        self.inner.max_receive_segments()
    }

    fn may_fragment(&self) -> bool {
        self.inner.may_fragment()
    }
}

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

fn server_config(
    seed: &[u8; 32],
    identity: &SwqosIdentity,
    options: EntryOptions,
    record: Arc<Record>,
    rejecting: Arc<AtomicBool>,
) -> quinn::ServerConfig {
    let certificate_key = options
        .certificate_key
        .unwrap_or(*identity.public_key_bytes());
    let certificate = CertificateDer::from(client_certificate_der(&certificate_key));
    let mut key = PKCS8_PREFIX.to_vec();
    key.extend_from_slice(seed);
    let key = PrivateKeyDer::try_from(key).unwrap();
    let signing_key = provider().key_provider.load_private_key(key).unwrap();
    let mut crypto = rustls::ServerConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&rustls::version::TLS13])
        .unwrap()
        .with_client_cert_verifier(Arc::new(Allowlist {
            provider: provider(),
            accepted: options.allowlist,
            delay: options.verify_delay,
            reject_reason: options.reject_reason,
            rejecting,
            record,
        }))
        .with_cert_resolver(Arc::new(FixedCertificate(Arc::new(CertifiedKey::new(
            vec![certificate],
            signing_key,
        )))));
    crypto.alpn_protocols = vec![options.alpn];
    let mut config = quinn::ServerConfig::with_crypto(Arc::new(
        quinn::crypto::rustls::QuicServerConfig::try_from(crypto).unwrap(),
    ));
    let mut transport = quinn::TransportConfig::default();
    transport.max_concurrent_uni_streams(options.max_uni_streams.into());
    transport.max_concurrent_bidi_streams(0_u8.into());
    transport.stream_receive_window(4096_u32.into());
    transport.receive_window(645_120_u32.into());
    transport.max_idle_timeout(Some(Duration::from_secs(30).try_into().unwrap()));
    config.transport_config(Arc::new(transport));
    config
}

/// Presents one certificate and signing key, without checking that they
/// match.
#[derive(Debug)]
struct FixedCertificate(Arc<CertifiedKey>);

impl ResolvesServerCert for FixedCertificate {
    fn resolve(&self, _client_hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        Some(Arc::clone(&self.0))
    }
}

struct Allowlist {
    provider: Arc<CryptoProvider>,
    accepted: Option<Vec<[u8; 32]>>,
    delay: Duration,
    reject_reason: Option<String>,
    rejecting: Arc<AtomicBool>,
    record: Arc<Record>,
}

impl std::fmt::Debug for Allowlist {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Allowlist").finish_non_exhaustive()
    }
}

impl ClientCertVerifier for Allowlist {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }

    fn verify_client_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _now: UnixTime,
    ) -> Result<ClientCertVerified, rustls::Error> {
        self.record
            .client_certificate_checks
            .fetch_add(1, Ordering::SeqCst);
        std::thread::sleep(self.delay);
        if let Some(reason) = &self.reject_reason {
            return Err(rustls::Error::General(reason.clone()));
        }
        let key = erpc_sdk::swqos::certificate_public_key(end_entity.as_ref())
            .filter(|_| !self.rejecting.load(Ordering::SeqCst));
        match (&self.accepted, key) {
            (None, Some(_)) => Ok(ClientCertVerified::assertion()),
            (Some(allowlist), Some(key)) if allowlist.contains(&key) => {
                Ok(ClientCertVerified::assertion())
            }
            _ => Err(rustls::Error::General(
                "Pubkey is not present in whitelist".to_owned(),
            )),
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}
