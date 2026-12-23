//! The configuration of the bridge client, its defaults, and its checks.

use std::{fmt, time::Duration};

use reqwest::{Client, header::HeaderValue, redirect::Policy};
use url::Url;

use super::errors::{BridgeErrorCode, BridgeResult, bridge_error};
use crate::config::{RpcEndpointConfig, debug_origin};

#[cfg(doc)]
use super::client::MayanSwiftV2BridgeClient;

pub(super) const DEFAULT_BUILDER_ENDPOINT: &str = "https://tx-builder.mayan.finance";
pub(super) const DEFAULT_EXPLORER_ENDPOINT: &str = "https://explorer-api.mayan.finance/v3";
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_MINIMUM_QUOTE_VALIDITY_SECONDS: u64 = 60;

/// Configuration for local Mayan source-swap preparation and unsigned builds.
#[derive(Clone)]
pub struct MayanSwiftV2LocalBuildConfig {
    /// Anonymous Mayan source-swap endpoint used for EURC preparation.
    pub source_swap_endpoint: String,
    /// Caller-owned Ethereum RPC used by Ethereum-source local builds.
    pub ethereum_rpc: Option<RpcEndpointConfig>,
    /// Caller-owned Solana RPC used by Solana-source local builds.
    pub solana_rpc: Option<RpcEndpointConfig>,
}

impl Default for MayanSwiftV2LocalBuildConfig {
    fn default() -> Self {
        Self::new()
    }
}

impl MayanSwiftV2LocalBuildConfig {
    /// Creates local-build configuration with Mayan's documented source-swap endpoint.
    #[must_use]
    pub fn new() -> Self {
        Self {
            source_swap_endpoint: "https://price-api.mayan.finance/v3".to_owned(),
            ethereum_rpc: None,
            solana_rpc: None,
        }
    }

    /// Overrides the anonymous source-swap endpoint.
    #[must_use]
    pub fn with_source_swap_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.source_swap_endpoint = endpoint.into();
        self
    }

    /// Configures the caller-owned Ethereum RPC used by local builds.
    #[must_use]
    pub fn with_ethereum_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.ethereum_rpc = Some(endpoint.into());
        self
    }

    /// Configures the caller-owned Solana RPC used by local builds.
    #[must_use]
    pub fn with_solana_rpc(mut self, endpoint: impl Into<RpcEndpointConfig>) -> Self {
        self.solana_rpc = Some(endpoint.into());
        self
    }
}

impl fmt::Debug for MayanSwiftV2LocalBuildConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("MayanSwiftV2LocalBuildConfig")
            .field(
                "source_swap_endpoint",
                &debug_origin(&self.source_swap_endpoint),
            )
            .field("ethereum_rpc", &self.ethereum_rpc)
            .field("solana_rpc", &self.solana_rpc)
            .finish()
    }
}

/// Configuration for [`MayanSwiftV2BridgeClient`].
#[derive(Clone)]
pub struct MayanSwiftV2BridgeConfig {
    pub(super) builder_endpoint: String,
    pub(super) explorer_endpoint: String,
    builder_api_key: Option<String>,
    allow_unauthenticated_build: bool,
    minimum_quote_validity_seconds: u64,
    timeout: Duration,
    local_build: Option<MayanSwiftV2LocalBuildConfig>,
}

impl Default for MayanSwiftV2BridgeConfig {
    fn default() -> Self {
        Self::new()
    }
}

impl MayanSwiftV2BridgeConfig {
    /// Creates a configuration using Mayan's documented hosted endpoints.
    #[must_use]
    pub fn new() -> Self {
        Self {
            builder_endpoint: DEFAULT_BUILDER_ENDPOINT.to_owned(),
            explorer_endpoint: DEFAULT_EXPLORER_ENDPOINT.to_owned(),
            builder_api_key: None,
            allow_unauthenticated_build: false,
            minimum_quote_validity_seconds: DEFAULT_MINIMUM_QUOTE_VALIDITY_SECONDS,
            timeout: DEFAULT_TIMEOUT,
            local_build: None,
        }
    }

    /// Overrides the builder endpoint, preserving any path prefix.
    #[must_use]
    pub fn with_builder_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.builder_endpoint = endpoint.into();
        self
    }

    /// Overrides the explorer endpoint, preserving any path prefix.
    #[must_use]
    pub fn with_explorer_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.explorer_endpoint = endpoint.into();
        self
    }

    /// Sets the provider-only builder API key.
    #[must_use]
    pub fn with_builder_api_key(mut self, key: impl Into<String>) -> Self {
        self.builder_api_key = Some(key.into());
        self
    }

    /// Allows an explicitly configured unauthenticated build endpoint.
    #[must_use]
    pub const fn with_allow_unauthenticated_build(mut self, allowed: bool) -> Self {
        self.allow_unauthenticated_build = allowed;
        self
    }

    /// Sets the minimum number of seconds a quote must remain valid.
    #[must_use]
    pub const fn with_minimum_quote_validity_seconds(mut self, seconds: u64) -> Self {
        self.minimum_quote_validity_seconds = seconds;
        self
    }

    /// Sets the provider request timeout.
    #[must_use]
    pub const fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// Configures explicit local source-swap preparation and unsigned builds.
    #[must_use]
    pub fn with_local_build(mut self, local_build: MayanSwiftV2LocalBuildConfig) -> Self {
        self.local_build = Some(local_build);
        self
    }
}

impl fmt::Debug for MayanSwiftV2BridgeConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("MayanSwiftV2BridgeConfig")
            .field("builder_endpoint", &debug_origin(&self.builder_endpoint))
            .field("explorer_endpoint", &debug_origin(&self.explorer_endpoint))
            .field(
                "builder_api_key",
                &self.builder_api_key.as_ref().map(|_| "[REDACTED]"),
            )
            .field(
                "allow_unauthenticated_build",
                &self.allow_unauthenticated_build,
            )
            .field(
                "minimum_quote_validity_seconds",
                &self.minimum_quote_validity_seconds,
            )
            .field("timeout", &self.timeout)
            .field("local_build", &self.local_build)
            .finish()
    }
}

fn normalize_provider_endpoint(source: &str) -> BridgeResult<Url> {
    if source.is_empty() || source.trim() != source || !source.contains("://") {
        return Err(bridge_error(BridgeErrorCode::InvalidArgument));
    }
    let endpoint =
        Url::parse(source).map_err(|_| bridge_error(BridgeErrorCode::InvalidArgument))?;
    if !endpoint.username().is_empty() || endpoint.password().is_some() {
        return Err(bridge_error(BridgeErrorCode::InvalidArgument));
    }
    if endpoint.query().is_some() || endpoint.fragment().is_some() {
        return Err(bridge_error(BridgeErrorCode::InvalidArgument));
    }
    let hostname = endpoint.host_str().unwrap_or_default();
    if endpoint.scheme() != "https"
        && !(endpoint.scheme() == "http"
            && matches!(hostname, "localhost" | "127.0.0.1" | "[::1]" | "::1"))
    {
        return Err(bridge_error(BridgeErrorCode::InvalidArgument));
    }
    if hostname.is_empty() || endpoint.port().is_some_and(|port| port == 0) {
        return Err(bridge_error(BridgeErrorCode::InvalidArgument));
    }
    let mut endpoint = endpoint;
    let path = endpoint.path().trim_end_matches('/').to_owned();
    endpoint.set_path(if path.is_empty() { "/" } else { &path });
    Ok(endpoint)
}

pub(super) fn normalize_bridge_config(
    config: MayanSwiftV2BridgeConfig,
) -> BridgeResult<NormalizedBridgeConfig> {
    if config.timeout.is_zero() || config.minimum_quote_validity_seconds > 300 {
        return Err(bridge_error(BridgeErrorCode::InvalidArgument));
    }
    let builder_endpoint = normalize_provider_endpoint(&config.builder_endpoint)?;
    let explorer_endpoint = normalize_provider_endpoint(&config.explorer_endpoint)?;
    let builder_api_key = config
        .builder_api_key
        .and_then(|value| if value.is_empty() { None } else { Some(value) });
    if let Some(key) = &builder_api_key {
        HeaderValue::from_str(key).map_err(|_| bridge_error(BridgeErrorCode::InvalidArgument))?;
    }
    let http_client = Client::builder()
        .redirect(Policy::none())
        .build()
        .map_err(|_| bridge_error(BridgeErrorCode::InvalidArgument))?;
    Ok(NormalizedBridgeConfig {
        builder_endpoint,
        explorer_endpoint,
        builder_api_key,
        allow_unauthenticated_build: config.allow_unauthenticated_build,
        minimum_quote_validity_seconds: config.minimum_quote_validity_seconds,
        timeout: config.timeout,
        http_client,
        local_build: config.local_build,
    })
}

pub(super) struct NormalizedBridgeConfig {
    pub(super) builder_endpoint: Url,
    pub(super) explorer_endpoint: Url,
    pub(super) builder_api_key: Option<String>,
    pub(super) allow_unauthenticated_build: bool,
    pub(super) minimum_quote_validity_seconds: u64,
    pub(super) timeout: Duration,
    pub(super) http_client: Client,
    pub(super) local_build: Option<MayanSwiftV2LocalBuildConfig>,
}
