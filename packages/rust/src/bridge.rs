//! Optional Mayan Swift v2 EURC and USDC bridge integration.
//!
//! This module is deliberately standalone from [`crate::ErpcClient`]. It
//! talks only to the explicitly configured Mayan builder and explorer
//! endpoints, keeps provider quote JSON byte-for-byte for a later build, and
//! never signs, submits, or broadcasts a transaction.

mod build;
mod capabilities;
mod capabilities_direction;
mod client;
mod config;
#[cfg(test)]
mod default_addresses;
mod errors;
mod http;
mod provider_quote;
mod provider_quote_fields;
mod quote;
mod request;
mod status;
mod strict_json;
#[cfg(test)]
mod tests;
mod types;
mod wire;

pub use client::{MayanSwiftV2BridgeClient, create_mayan_swift_v2_bridge_client};
pub use config::{MayanSwiftV2BridgeConfig, MayanSwiftV2LocalBuildConfig};
pub use errors::{BridgeError, BridgeErrorCode, BridgeResult};
pub use types::{
    BridgeClient, MayanEvmUnsignedTransaction, MayanSolanaUnsignedTransaction,
    MayanSwiftV2Allowance, MayanSwiftV2Build, MayanSwiftV2BuildRequest, MayanSwiftV2BuildResult,
    MayanSwiftV2BuildUnsignedRequest, MayanSwiftV2BuildValidation, MayanSwiftV2Quote,
    MayanSwiftV2QuoteRequest, MayanSwiftV2QuoteResult, MayanSwiftV2SourceSwap, MayanSwiftV2Status,
    MayanSwiftV2StatusRequest, MayanSwiftV2StatusResult, MayanSwiftV2UnsignedTransaction,
};

pub(crate) use capabilities_direction::{BridgeAsset, DirectionFacts};
pub(crate) use errors::{bridge_error, bridge_error_status};
pub(crate) use quote::{validate_normalized_quote_shape, validate_raw_quote_for_build};
pub(crate) use request::{is_evm_address, normalize_evm_address};
pub(crate) use strict_json::{
    ProviderResponse, object_value, parse_provider_response, required_node,
};
pub(crate) use wire::{decode_base58, decode_base64, encode_base58, encode_base64};
