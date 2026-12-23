//! One endpoint owned by the caller.

use std::fmt;

use super::endpoints_url::debug_origin;

/// Configuration for one caller-owned JSON-RPC endpoint.
///
/// The HTTP URL is the complete request target. Its path and query are
/// preserved exactly and no eRPC route or API-key query parameter is added.
/// A WebSocket URL, when supplied, is independent from the HTTP URL.
#[derive(Clone)]
pub struct RpcEndpointConfig {
    /// Complete HTTP(S) JSON-RPC request target.
    pub http_url: String,
    /// Optional complete WS(S) subscription target.
    pub websocket_url: Option<String>,
    /// Headers scoped to this endpoint's HTTP JSON-RPC requests only.
    pub headers: Vec<(String, String)>,
}

impl fmt::Debug for RpcEndpointConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("RpcEndpointConfig")
            .field("http_url", &debug_origin(&self.http_url))
            .field(
                "websocket_url",
                &self.websocket_url.as_deref().map(debug_origin),
            )
            .field(
                "header_names",
                &self
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

impl RpcEndpointConfig {
    /// Starts an endpoint configuration with a complete HTTP(S) URL.
    #[must_use]
    pub fn new(http_url: impl Into<String>) -> Self {
        Self {
            http_url: http_url.into(),
            websocket_url: None,
            headers: Vec::new(),
        }
    }

    /// Replaces the complete HTTP(S) request target.
    #[must_use]
    pub fn with_http_url(mut self, http_url: impl Into<String>) -> Self {
        self.http_url = http_url.into();
        self
    }

    /// Sets the independent complete WS(S) subscription target.
    #[must_use]
    pub fn with_websocket_url(mut self, websocket_url: impl Into<String>) -> Self {
        self.websocket_url = Some(websocket_url.into());
        self
    }

    /// Sets the independent complete WS(S) subscription target.
    #[must_use]
    pub fn with_websocket(self, websocket_url: impl Into<String>) -> Self {
        self.with_websocket_url(websocket_url)
    }

    /// Adds an HTTP header scoped to this endpoint.
    #[must_use]
    pub fn with_header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    /// Replaces the endpoint-scoped headers.
    #[must_use]
    pub fn with_headers<I, N, V>(mut self, headers: I) -> Self
    where
        I: IntoIterator<Item = (N, V)>,
        N: Into<String>,
        V: Into<String>,
    {
        self.headers = headers
            .into_iter()
            .map(|(name, value)| (name.into(), value.into()))
            .collect();
        self
    }
}

impl From<&str> for RpcEndpointConfig {
    fn from(http_url: &str) -> Self {
        Self::new(http_url)
    }
}

impl From<String> for RpcEndpointConfig {
    fn from(http_url: String) -> Self {
        Self::new(http_url)
    }
}

impl Default for RpcEndpointConfig {
    fn default() -> Self {
        Self::new("")
    }
}

/// Configuration for one caller-owned binary Sui gRPC-Web endpoint.
///
/// The URL is a base prefix. Each supported Sui method is appended to it at
/// request time while preserving its encoded path and query string.
#[derive(Clone)]
pub struct SuiGrpcWebEndpointConfig {
    /// Base HTTP(S) URL for the caller-owned binary gRPC-Web service.
    pub base_url: String,
    /// Headers scoped to this Sui endpoint only.
    pub headers: Vec<(String, String)>,
}

impl fmt::Debug for SuiGrpcWebEndpointConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("SuiGrpcWebEndpointConfig")
            .field("origin", &debug_origin(&self.base_url))
            .field(
                "header_names",
                &self
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

impl SuiGrpcWebEndpointConfig {
    /// Starts a Sui configuration with a base HTTP(S) URL.
    #[must_use]
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            headers: Vec::new(),
        }
    }

    /// Replaces the base HTTP(S) URL.
    #[must_use]
    pub fn with_base_url(mut self, base_url: impl Into<String>) -> Self {
        self.base_url = base_url.into();
        self
    }

    /// Adds a header scoped to this Sui endpoint.
    #[must_use]
    pub fn with_header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    /// Replaces the endpoint-scoped headers.
    #[must_use]
    pub fn with_headers<I, N, V>(mut self, headers: I) -> Self
    where
        I: IntoIterator<Item = (N, V)>,
        N: Into<String>,
        V: Into<String>,
    {
        self.headers = headers
            .into_iter()
            .map(|(name, value)| (name.into(), value.into()))
            .collect();
        self
    }
}

impl From<&str> for SuiGrpcWebEndpointConfig {
    fn from(base_url: &str) -> Self {
        Self::new(base_url)
    }
}

impl From<String> for SuiGrpcWebEndpointConfig {
    fn from(base_url: String) -> Self {
        Self::new(base_url)
    }
}
