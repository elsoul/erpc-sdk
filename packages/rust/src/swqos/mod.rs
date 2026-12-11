//! Send signed Solana transactions to SWQoS Premium entries over QUIC.
//!
//! Enabled by the `swqos` Cargo feature. A client is configured per
//! provider ([`SwqosProvider`]); the default, and today the only, provider is
//! `erpc_swqos`, the six ERPC SWQoS Premium entries. The SDK only carries bytes the
//! caller already signed: it never holds a wallet, and the QUIC identity
//! ([`SwqosIdentity`]) is a connection credential that never signs a
//! transaction.
//!
//! ```no_run
//! # async fn example(signed_transaction: Vec<u8>) -> Result<(), erpc_sdk::swqos::SwqosError> {
//! use erpc_sdk::swqos::{Swqos, SwqosRegion};
//!
//! let swqos = Swqos::builder()
//!     .identity_from_env("ERPC_SWQOS_IDENTITY")?
//!     .regions([SwqosRegion::Frankfurt, SwqosRegion::Amsterdam])
//!     .connect()
//!     .await?;
//! let sent = swqos.send(signed_transaction).await?;
//! println!("{} handed off to {:?}", sent.signature(), sent.region());
//! # Ok(())
//! # }
//! ```
//!
//! Three outcomes are reported separately: [`Swqos::send`] returns when the
//! bytes are handed to QUIC, [`SendReceipt::acknowledged`] when the QUIC
//! stack of whoever answered the connection has received them, and
//! [`SolanaClient::swqos_confirm`](crate::SolanaClient::swqos_confirm) when
//! the transaction has landed (or, by the RPC's finalized bank and
//! transaction history, cannot land any more; this assumes the RPC node has
//! caught up with the cluster's finalized chain).
//!
//! The SDK accepts signed transactions with or without a tip instruction.
//! Without a tip, the transaction is still sent to the leader's TPU over the
//! staked SWQoS connection. If it carries a tip that meets the conditions in
//! the SWQoS Premium guide and the slot's leader runs a block engine that
//! SWQoS Premium is connected to, the transaction is also sent to that block
//! engine. In other slots, the tip adds no delivery path.
//!
//! ## Send a stream of independent transactions
//!
//! Keep one connection open. For a stream of signed transactions,
//! submit the next payload as soon as the previous handoff completes. Overlap
//! receipt observation so a delayed ACK for one signature does not queue every
//! later signal behind it. This example uses `futures-util` 0.3 and Tokio's
//! `time` feature.
//!
//! ```rust,no_run
//! use std::time::Duration;
//! use erpc_sdk::swqos::{Swqos, SwqosError};
//! use futures_util::{Stream, StreamExt};
//!
//! enum EntryResult {
//!     Acknowledged,
//!     SendFailed(SwqosError),
//!     AckFailed(SwqosError),
//!     AckTimedOut,
//! }
//!
//! async fn send_ready(
//!     sender: &Swqos,
//!     ready: impl Stream<Item = (String, Vec<u8>)>,
//!     record: impl Fn(String, EntryResult),
//! ) {
//!     // The signer supplies each transaction's signature and signed bytes.
//!     let submissions = ready.then(|(signature, bytes)| async move {
//!         (signature, sender.send(bytes).await)
//!     });
//!     let record = &record;
//!     submissions.for_each_concurrent(Some(8), |(signature, sent)| async move {
//!         let outcome = match sent {
//!             Ok(receipt) => match tokio::time::timeout(
//!                 Duration::from_secs(2),
//!                 receipt.acknowledged(),
//!             ).await {
//!                 Ok(Ok(())) => EntryResult::Acknowledged,
//!                 Ok(Err(error)) => EntryResult::AckFailed(error),
//!                 Err(_) => EntryResult::AckTimedOut,
//!             },
//!             Err(error) => EntryResult::SendFailed(error),
//!         };
//!         record(signature, outcome);
//!     }).await;
//! }
//! ```
//!
//! Handoffs follow input order. Up to eight receipts can await observation,
//! and results may arrive in a different order. When all eight slots are
//! occupied the stream applies backpressure. Pace the input for the key's
//! rate limit and keep its upstream queue bounded. Record results by signature
//! and check landing separately through Solana RPC. A timed-out ACK leaves
//! delivery uncertain. Each input is submitted once. For transactions that
//! depend on an earlier execution, wait for that transaction's required
//! commitment before submitting the dependent one.

// "SWQoS" is the product name, not a code identifier.
#![allow(clippy::doc_markdown)]

mod budget;
mod cert;
mod check;
mod client;
mod confirm;
mod error;
mod identity;
mod tls;

pub use crate::generated::swqos::{SwqosProvider, SwqosRegion};
pub use check::{CheckedTransaction, TransactionFormat, check_transaction};
pub use client::{ConnectionInfo, SendReceipt, Swqos, SwqosBuilder, SwqosWarning};
pub use confirm::{ConfirmOptions, Landing, LandingQuery, SwqosCommitment};
pub use error::{CheckError, ConfigError, ConfirmError, ConnectError, SendError, SwqosError};
pub use identity::SwqosIdentity;

/// The date the bundled entry data (addresses, limits) was last confirmed,
/// `YYYY-MM-DD`.
pub const DATA_AS_OF: &str = crate::generated::swqos::DATA_AS_OF;

/// The largest transaction one entry stream accepts, in bytes.
pub const MAX_STREAM_BYTES: usize = crate::generated::swqos::MAX_STREAM_BYTES;

/// Concurrent streams one entry connection allows.
pub const MAX_CONCURRENT_STREAMS: u32 = crate::generated::swqos::MAX_CONCURRENT_UNI_STREAMS;

/// New connections the SDK opens per identity per minute, counted in this
/// process across every region. The budget is per identity, so other
/// processes using the same identity share it.
pub const CONNECTIONS_PER_MINUTE: usize =
    crate::generated::swqos::CONNECTIONS_PER_MINUTE_PER_IDENTITY;

/// The ALPN protocol the entries expect.
pub const ALPN: &[u8] = crate::generated::swqos::ALPN;

/// The client certificate DER the SDK presents for `public_key` (exposed so
/// the layout can be compared with other Solana QUIC clients).
#[must_use]
pub fn client_certificate_der(public_key: &[u8; 32]) -> Vec<u8> {
    cert::client_certificate_der(public_key)
}

/// The Ed25519 public key in a certificate's SubjectPublicKeyInfo, read by
/// walking the DER structure.
#[must_use]
pub fn certificate_public_key(certificate: &[u8]) -> Option<[u8; 32]> {
    cert::ed25519_public_key(certificate)
}
