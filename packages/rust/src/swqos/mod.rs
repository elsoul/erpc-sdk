//! Send signed Solana transactions to SWQoS Premium entries over QUIC.
//!
//! Enabled by the `swqos` Cargo feature. A client is configured per
//! provider ([`SwqosProvider`]); the default, and today the only, provider is
//! `erpc_swqos`, the six ERPC SWQoS Premium entries. The SDK only carries bytes the
//! caller already signed: it never holds a wallet, and the QUIC identity
//! ([`SwqosIdentity`]) is a connection credential that never signs a
//! transaction.
//!
//! Register the identity's public key with an hourly contract for each region
//! you use in the dashboard at <https://dashboard.erpc.global/en/user/swqos>;
//! the price is shown there and at <https://erpc.global/en/price/>. Closing the
//! connection does not end the contract: end it with **Cancel now** in the
//! dashboard to stop hourly billing. The terms are in the
//! [SWQoS Premium guide](https://erpc.global/en/doc/rpc/swqos-premium/).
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
//! the [SWQoS Premium guide](https://erpc.global/en/doc/rpc/swqos-premium/) and the slot's leader runs a block engine that
//! SWQoS Premium is connected to, the transaction is also sent to that block
//! engine. In other slots, the tip adds no delivery path.
//!
//! ## Check the connection
//!
//! A program that only connects, prints what each region answered, and closes
//! (it needs `tokio` with the `macros` and `rt-multi-thread` features and the
//! identity keypair JSON in `ERPC_SWQOS_IDENTITY`):
//!
//! ```no_run
//! use erpc_sdk::swqos::{Swqos, SwqosError, SwqosRegion};
//!
//! #[tokio::main]
//! async fn main() {
//!     if let Err(error) = run().await {
//!         // The message includes the next step; `error.next_step()`
//!         // returns just that sentence.
//!         eprintln!("{error}");
//!         std::process::exit(1);
//!     }
//! }
//!
//! async fn run() -> Result<(), SwqosError> {
//!     let swqos = Swqos::builder()
//!         .identity_from_env("ERPC_SWQOS_IDENTITY")?
//!         .regions([SwqosRegion::London])
//!         .connect()
//!         .await?;
//!     println!("identity {}", swqos.identity());
//!     for connection in swqos.connections() {
//!         println!(
//!             "{} {} handshake {:?}, server identity {}",
//!             connection.region.as_str(),
//!             connection.address,
//!             connection.handshake,
//!             connection.server_identity.as_deref().unwrap_or("unreadable"),
//!         );
//!     }
//!     swqos.close().await;
//!     Ok(())
//! }
//! ```
//!
//! ## Add an optional tip
//!
//! Available from 0.13.2. A tip is optional. To add one, put a System Program transfer of at least
//! [`MIN_TIP_LAMPORTS`] to [`tip_recipient`] in the same transaction, before
//! you sign it. In a v0 transaction keep the recipient in the static account
//! list, not in an address lookup table. The SDK does not build transactions,
//! so create the instruction with the Solana crates your application already
//! uses.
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
mod tip;
mod tls;

pub use crate::generated::swqos::{SwqosProvider, SwqosRegion, TipRecipient};
pub use check::{CheckedTransaction, TransactionFormat, check_transaction};
pub use client::{ConnectionInfo, SendReceipt, Swqos, SwqosBuilder, SwqosWarning};
pub use confirm::{ConfirmOptions, Landing, LandingQuery, SwqosCommitment};
pub use error::{CheckError, ConfigError, ConfirmError, ConnectError, SendError, SwqosError};
pub use identity::SwqosIdentity;
pub use tip::tip_recipient;

/// The date the bundled entry data (addresses, limits) was last confirmed,
/// `YYYY-MM-DD`.
pub const DATA_AS_OF: &str = crate::generated::swqos::DATA_AS_OF;

/// The accounts a tip can be paid to, in data order (the provider's list).
///
/// A tip is a System Program transfer to one of these accounts. Index the
/// array to choose one yourself, or call [`tip_recipient`].
pub const TIP_RECIPIENTS: [TipRecipient; crate::generated::swqos::TIP_RECIPIENTS.len()] =
    crate::generated::swqos::TIP_RECIPIENTS;

/// The smallest tip, in lamports, the provider's documentation lists.
pub const MIN_TIP_LAMPORTS: u64 = crate::generated::swqos::MIN_TIP_LAMPORTS;

/// The date the tip accounts and the minimum were last read from the
/// provider's documentation, `YYYY-MM-DD`. It is separate from
/// [`DATA_AS_OF`], which dates the entry addresses.
pub const TIP_DATA_AS_OF: &str = crate::generated::swqos::TIP_DATA_AS_OF;

/// The largest transaction one entry stream accepts, in bytes.
pub const MAX_STREAM_BYTES: usize = crate::generated::swqos::MAX_STREAM_BYTES;

/// Concurrent streams one entry connection allows.
pub const MAX_CONCURRENT_STREAMS: u32 = crate::generated::swqos::MAX_CONCURRENT_UNI_STREAMS;

/// New connections the SDK opens per identity per minute, counted in this
/// process across every region. The entry operator's limit is per identity,
/// so other processes using the same identity count against it too; this
/// process does not see them.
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
