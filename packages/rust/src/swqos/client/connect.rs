//! One handshake, and what a refusal means.

use std::{
    net::SocketAddr,
    time::{Duration, Instant},
};

use quinn::ConnectionError;

use super::{ConnectionInfo, Inner, Live, Target};
use crate::{
    generated::swqos::{CONNECTIONS_PER_MINUTE_PER_IDENTITY, SERVER_NAME},
    swqos::{
        SwqosRegion, budget,
        error::{ConnectError, peer_text},
        tls,
    },
};

const HANDSHAKE_DONE_POLL: Duration = Duration::from_millis(1);
/// QUIC error code for the TLS `no_application_protocol` alert (`0x100 + 120`).
const NO_APPLICATION_PROTOCOL: u64 = 0x100 + 120;
/// QUIC error codes that carry a TLS alert (`0x100 + alert`).
const TLS_ALERTS: std::ops::RangeInclusive<u64> = 0x100..=0x1ff;

impl Inner {
    pub(super) async fn connect_one(&self, target: &Target) -> Result<Live, ConnectError> {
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
                .map(|key| crate::shared::encoding::encode_base58(&key)),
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
