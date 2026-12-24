//! Client configuration: the defaults, one endpoint, and the whole client.

mod client;
mod client_debug;
mod client_resolve;
mod client_setters;
mod defaults;
mod endpoints;
mod endpoints_redaction;
mod endpoints_resolve;
mod endpoints_url;

pub use client::ErpcClientConfig;
pub(crate) use client_resolve::ResolvedErpcClientConfig;
pub use defaults::{
    DEFAULT_ACCOUNT_ENDPOINT, DEFAULT_ARBITRUM_ENDPOINT, DEFAULT_ARC_ENDPOINT,
    DEFAULT_AVALANCHE_ENDPOINT, DEFAULT_BASE_ENDPOINT, DEFAULT_BSC_ENDPOINT, DEFAULT_ENDPOINT,
    DEFAULT_HYPERLIQUID_ENDPOINT, DEFAULT_KAIA_ENDPOINT, DEFAULT_MONAD_ENDPOINT,
    DEFAULT_NEAR_ENDPOINT, DEFAULT_OPTIMISM_ENDPOINT, DEFAULT_POLYGON_ENDPOINT,
    DEFAULT_ROBINHOOD_ENDPOINT, DEFAULT_SONEIUM_ENDPOINT, DEFAULT_SUI_ENDPOINT, DEFAULT_TIMEOUT,
    DEFAULT_TRON_ENDPOINT, DEFAULT_USER_ENDPOINT,
};
pub use endpoints::{RpcEndpointConfig, SuiGrpcWebEndpointConfig};
pub(crate) use endpoints_redaction::{
    header_names, hosted_redaction_secrets, redaction_secrets_for_endpoint,
    redaction_secrets_for_headers,
};
pub(crate) use endpoints_resolve::{ResolvedRpcEndpoint, parse_headers};
pub(crate) use endpoints_url::{
    debug_origin, endpoint, endpoint_with_path, login_headers, origin, public_endpoint,
    websocket_url,
};
