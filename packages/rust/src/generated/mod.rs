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

/// Messages of the Sui RPC v2 methods.
///
/// Every message has all fields of the public Sui RPC v2 schema. A field that
/// was not sent is `None`, or empty for a list or map. Enum fields hold the
/// number, so a value this version does not know is kept. The method of the
/// same name returns the enum, or its first value for such a number.
///
/// The `google.protobuf` messages come from the `prost-types` crate and are
/// exported here too.
#[allow(clippy::large_enum_variant, missing_docs)]
pub mod sui_rpc_v2;

#[allow(missing_docs)]
pub mod swap_execution_capabilities;

#[cfg(feature = "swqos")]
#[allow(clippy::doc_markdown)]
pub mod swqos;

#[allow(missing_docs)]
pub mod token_catalog;

#[allow(missing_docs)]
pub mod token_rankings;
