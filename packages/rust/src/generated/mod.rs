//! Generated catalog and token-ranking data.
//!
//! The catalog source and emitters live in the repository registry. This
//! module only wires the generated Rust data into the crate; the generated
//! file itself must be refreshed with the registry generator.

#[allow(missing_docs)]
pub mod dex_catalog;

#[allow(missing_docs)]
pub mod bridge_capabilities;

pub mod documented_rpc_methods;

#[allow(missing_docs)]
pub mod swap_execution_capabilities;

#[cfg(feature = "swqos")]
#[allow(clippy::doc_markdown)]
pub mod swqos;

#[allow(missing_docs)]
pub mod token_catalog;

#[allow(missing_docs)]
pub mod token_rankings;
