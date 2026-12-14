//! The Rust crate's local stand-in for an entry, handed to JavaScript.
//!
//! Built in only with the `test-entry` feature, for the package's tests; a
//! published addon does not contain it. The stand-in itself is
//! `packages/rust/tests/support/swqos_entry.rs`, taken in unchanged, and the
//! values the tests compare with come from the Rust crate's generated data
//! file, taken in the same way.

use std::time::Duration;

use napi::{Error, Result, bindgen_prelude::Buffer};
use napi_derive::napi;

#[path = "../../rust/tests/support/swqos_entry.rs"]
#[allow(dead_code)]
mod swqos_entry;

#[path = "../../rust/src/generated/swqos.rs"]
#[allow(dead_code, rustdoc::broken_intra_doc_links)]
mod generated;

use swqos_entry::{EntryOptions, FakeEntry};

/// How the stand-in behaves; absent fields keep the stand-in's defaults.
#[napi(object)]
pub struct FakeEntryOptions {
    pub allowlist: Option<Vec<Buffer>>,
    pub alpn: Option<Buffer>,
    pub max_uni_streams: Option<u32>,
    pub verify_delay_ms: Option<u32>,
    pub reject_reason: Option<String>,
    pub certificate_key: Option<Buffer>,
}

fn key(bytes: &Buffer) -> Result<[u8; 32]> {
    <[u8; 32]>::try_from(&bytes[..])
        .map_err(|_| Error::from_reason("a public key must be 32 bytes"))
}

/// A running stand-in entry on a loopback port.
#[napi]
pub struct NativeFakeEntry {
    inner: Option<FakeEntry>,
}

#[napi]
pub fn fake_entry_start(options: FakeEntryOptions) -> Result<NativeFakeEntry> {
    let mut entry = EntryOptions::default();
    if let Some(keys) = &options.allowlist {
        entry.allowlist = Some(keys.iter().map(key).collect::<Result<_>>()?);
    }
    if let Some(alpn) = &options.alpn {
        entry.alpn = alpn.to_vec();
    }
    if let Some(count) = options.max_uni_streams {
        entry.max_uni_streams = count;
    }
    if let Some(ms) = options.verify_delay_ms {
        entry.verify_delay = Duration::from_millis(u64::from(ms));
    }
    entry.reject_reason = options.reject_reason.clone();
    if let Some(certificate_key) = &options.certificate_key {
        entry.certificate_key = Some(key(certificate_key)?);
    }
    Ok(NativeFakeEntry {
        inner: Some(FakeEntry::start(entry)),
    })
}

#[napi]
impl NativeFakeEntry {
    fn entry(&self) -> Result<&FakeEntry> {
        self.inner
            .as_ref()
            .ok_or_else(|| Error::from_reason("the stand-in entry is stopped"))
    }

    #[napi]
    pub fn address(&self) -> Result<String> {
        Ok(self.entry()?.address().to_string())
    }

    #[napi]
    pub fn server_identity(&self) -> Result<String> {
        Ok(self.entry()?.server_identity())
    }

    #[napi]
    pub fn client_certificate_checks(&self) -> Result<u32> {
        Ok(u32::try_from(self.entry()?.client_certificate_checks()).unwrap_or(u32::MAX))
    }

    #[napi]
    pub fn connections(&self) -> Result<u32> {
        Ok(u32::try_from(self.entry()?.connections()).unwrap_or(u32::MAX))
    }

    #[napi]
    pub fn closed(&self) -> Result<u32> {
        Ok(u32::try_from(self.entry()?.closed()).unwrap_or(u32::MAX))
    }

    /// Bytes of every stream received, in arrival order.
    #[napi]
    pub fn streams(&self) -> Result<Vec<Buffer>> {
        Ok(self
            .entry()?
            .streams()
            .into_iter()
            .map(Buffer::from)
            .collect())
    }

    /// TLS server names the clients asked for.
    #[napi]
    pub fn server_names(&self) -> Result<Vec<String>> {
        Ok(self.entry()?.server_names())
    }

    #[napi]
    pub fn close_all_connections(&self) -> Result<()> {
        self.entry()?.close_all_connections();
        Ok(())
    }

    #[napi]
    pub fn drop_incoming_datagrams(&self) -> Result<()> {
        self.entry()?.drop_incoming_datagrams();
        Ok(())
    }

    #[napi]
    pub fn reject_every_identity(&self) -> Result<()> {
        self.entry()?.reject_every_identity();
        Ok(())
    }

    #[napi]
    pub fn stop_rejecting_identities(&self) -> Result<()> {
        self.entry()?.stop_rejecting_identities();
        Ok(())
    }

    /// Stops the entry and waits for its thread.
    #[napi]
    pub fn stop(&mut self) {
        self.inner = None;
    }
}

/// The TLS server name in the Rust crate's generated data.
#[napi]
#[must_use]
pub fn generated_server_name() -> String {
    generated::SERVER_NAME.to_owned()
}

/// The ALPN protocol in the Rust crate's generated data.
#[napi]
#[must_use]
pub fn generated_alpn() -> Buffer {
    Buffer::from(generated::ALPN.to_vec())
}
