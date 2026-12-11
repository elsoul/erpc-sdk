//! TLS 1.3 and QUIC transport configuration for SWQoS Premium entries.

use std::{sync::Arc, time::Duration};

use rustls::{
    DigitallySignedStruct, SignatureScheme,
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::CryptoProvider,
    pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime},
};

use super::{SwqosIdentity, cert, error::ConfigError};
use crate::generated::swqos::ALPN;

/// Keep-alive interval (the Agave QUIC client value).
pub(crate) const KEEP_ALIVE_INTERVAL: Duration = Duration::from_secs(1);
/// Idle timeout (the Agave QUIC client value; equal to what the entries advertise).
pub(crate) const IDLE_TIMEOUT: Duration =
    Duration::from_millis(crate::generated::swqos::ENTRY_MAX_IDLE_TIMEOUT_MS);
/// One 1232-byte transaction plus QUIC overhead fits one datagram of this size.
const INITIAL_MTU: u16 = 1452;

/// The ring provider, selected explicitly rather than from process defaults.
pub(crate) fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// Accepts the entry's self-signed certificate without a chain (there is no
/// chain to verify) and without comparing its key with an expected one (the
/// provider does not keep the key stable), but still verifies the TLS 1.3
/// handshake signature, so the peer must hold the private key for the
/// certificate it presents.
#[derive(Debug)]
struct SelfSignedServer {
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for SelfSignedServer {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Err(rustls::Error::PeerIncompatible(
            rustls::PeerIncompatible::Tls12NotOffered,
        ))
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

/// Builds the TLS client configuration for `identity`. Every region's
/// configuration is a clone, so they share one client key.
pub(crate) fn client_crypto(identity: &SwqosIdentity) -> Result<rustls::ClientConfig, ConfigError> {
    let transport_error = |detail: String| ConfigError::Transport { detail };
    let provider = provider();
    let certificate =
        CertificateDer::from(cert::client_certificate_der(identity.public_key_bytes()));
    let key = PrivateKeyDer::try_from(cert::private_key_der(identity.seed()).to_vec())
        .map_err(|error| transport_error(error.to_owned()))?;
    let mut crypto = rustls::ClientConfig::builder_with_provider(Arc::clone(&provider))
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|error| transport_error(error.to_string()))?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(SelfSignedServer { provider }))
        .with_client_auth_cert(vec![certificate], key)
        .map_err(|error| transport_error(error.to_string()))?;
    crypto.alpn_protocols = vec![ALPN.to_vec()];
    // A full handshake every time, so the entry re-checks the client certificate.
    crypto.resumption = rustls::client::Resumption::disabled();
    Ok(crypto)
}

/// Builds one region's QUIC client configuration from `crypto`.
pub(crate) fn client_config(
    crypto: &rustls::ClientConfig,
) -> Result<quinn::ClientConfig, ConfigError> {
    let transport_error = |detail: String| ConfigError::Transport { detail };
    let crypto = quinn::crypto::rustls::QuicClientConfig::try_from(crypto.clone())
        .map_err(|error| transport_error(error.to_string()))?;
    let mut transport = quinn::TransportConfig::default();
    transport.keep_alive_interval(Some(KEEP_ALIVE_INTERVAL));
    transport.max_idle_timeout(Some(
        quinn::IdleTimeout::try_from(IDLE_TIMEOUT)
            .map_err(|error| transport_error(error.to_string()))?,
    ));
    transport.max_concurrent_bidi_streams(0_u8.into());
    transport.max_concurrent_uni_streams(0_u8.into());
    transport.initial_mtu(INITIAL_MTU);
    let mut config = quinn::ClientConfig::new(Arc::new(crypto));
    config.transport_config(Arc::new(transport));
    Ok(config)
}

/// The Ed25519 public key of the certificate the peer presented.
pub(crate) fn peer_public_key(connection: &quinn::Connection) -> Option<[u8; 32]> {
    let identity = connection.peer_identity()?;
    let certificates = identity.downcast::<Vec<CertificateDer<'static>>>().ok()?;
    cert::ed25519_public_key(certificates.first()?.as_ref())
}
