//! Node-API addon of the SWQoS Premium npm package.
//!
//! Every connection, handshake, check and send is the Rust `erpc-sdk` swqos
//! client. This crate only moves values across the boundary: a failure is
//! returned as a [`Failure`] (never thrown), so the TypeScript layer can turn
//! it into the error class of its stage.

// The `napi` macros register the exports only outside `cfg(test)`.
#![cfg_attr(test, allow(dead_code))]

mod failure;
mod identity;
mod outcome;
mod session;
#[cfg(feature = "test-entry")]
mod test_entry;

use erpc_sdk::swqos::{self, SwqosProvider, SwqosRegion};
use napi_derive::napi;

pub use failure::Failure;

/// A region's name and entry code.
#[napi(object)]
pub struct RegionInfo {
    pub name: String,
    pub code: String,
}

/// The values the TypeScript package re-exports; read from Rust at run time.
#[napi(object)]
pub struct Constants {
    pub regions: Vec<RegionInfo>,
    pub providers: Vec<String>,
    pub default_provider: String,
    pub data_as_of: String,
    pub max_stream_bytes: u32,
    pub max_concurrent_streams: u32,
    pub connections_per_minute: u32,
}

#[napi]
#[must_use]
pub fn constants() -> Constants {
    Constants {
        regions: SwqosRegion::ALL
            .iter()
            .map(|region| RegionInfo {
                name: region.as_str().to_owned(),
                code: region.code().to_owned(),
            })
            .collect(),
        providers: vec![SwqosProvider::ErpcSwqos.as_str().to_owned()],
        default_provider: SwqosProvider::default().as_str().to_owned(),
        data_as_of: swqos::DATA_AS_OF.to_owned(),
        max_stream_bytes: u32::try_from(swqos::MAX_STREAM_BYTES).unwrap_or(u32::MAX),
        max_concurrent_streams: swqos::MAX_CONCURRENT_STREAMS,
        connections_per_minute: u32::try_from(swqos::CONNECTIONS_PER_MINUTE).unwrap_or(u32::MAX),
    }
}
