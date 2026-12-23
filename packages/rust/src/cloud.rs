//! ERPC Cloud API client.

mod catalog;
mod credit;
mod resources;

use std::{collections::HashMap, fmt, time::Duration};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    DEFAULT_TIMEOUT, DEFAULT_USER_ENDPOINT, ErpcError, Result,
    config::{ResolvedErpcClientConfig, debug_origin, endpoint},
    rest::RestTransport,
    usage::UsageClient,
};

pub use catalog::{
    CloudCatalogClient, CloudOffering, CloudOfferingBilling, CloudOfferingCompute,
    CloudOfferingComputeTenancy, CloudOfferingSolana, CloudOfferingSolanaTransport,
};
pub use credit::{CloudCredit, CloudCreditAlertLevel, CloudCreditClient};
pub use resources::{
    CloudResource, CloudResourceBillingStatus, CloudResourceKind, CloudResourceMode,
    CloudResourceStatus, CloudResourceStatusBilling, CloudResourcesClient,
};

/// Configuration for an authenticated ERPC Cloud client.
#[derive(Clone)]
pub struct ErpcCloudClientConfig {
    access_token: String,
    /// Cloud API endpoint.
    pub endpoint: String,
    /// Extra request headers.
    pub headers: Vec<(String, String)>,
    /// Request timeout.
    pub timeout: Duration,
}

impl ErpcCloudClientConfig {
    /// Creates a configuration with the production endpoint.
    #[must_use]
    pub fn new(access_token: impl Into<String>) -> Self {
        Self {
            access_token: access_token.into(),
            endpoint: DEFAULT_USER_ENDPOINT.to_owned(),
            headers: Vec::new(),
            timeout: DEFAULT_TIMEOUT,
        }
    }

    /// Overrides the Cloud API endpoint.
    #[must_use]
    pub fn with_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.endpoint = endpoint.into();
        self
    }

    /// Adds a request header.
    #[must_use]
    pub fn with_header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    /// Overrides the request timeout.
    #[must_use]
    pub const fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }
}

impl fmt::Debug for ErpcCloudClientConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ErpcCloudClientConfig")
            .field("access_token", &"[REDACTED]")
            .field("endpoint", &debug_origin(&self.endpoint))
            .field(
                "header_names",
                &self
                    .headers
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
            )
            .field("timeout", &self.timeout)
            .finish()
    }
}

/// Authenticated Cloud catalog, credit, resources, and usage APIs.
#[derive(Clone)]
pub struct ErpcCloudClient {
    /// Available resource offerings.
    pub catalog: CloudCatalogClient,
    /// Credit and burn-rate snapshot.
    pub credit: CloudCreditClient,
    /// Provisioned resource inventory and status.
    pub resources: CloudResourcesClient,
    /// Monthly API key usage.
    pub usage: UsageClient,
}

impl ErpcCloudClient {
    /// Creates a Cloud client after validating its access token and endpoint.
    pub fn new(config: ErpcCloudClientConfig) -> Result<Self> {
        let access_token = config.access_token.trim().to_owned();
        if access_token.is_empty() {
            return Err(ErpcError::Config(
                "access_token must not be empty".to_owned(),
            ));
        }
        if config.timeout.is_zero() {
            return Err(ErpcError::Config("timeout must be positive".to_owned()));
        }
        let mut headers = HeaderMap::new();
        for (name, value) in config.headers {
            let name: HeaderName = name
                .parse()
                .map_err(|_| ErpcError::Config("header name is invalid".to_owned()))?;
            let value: HeaderValue = value
                .parse()
                .map_err(|_| ErpcError::Config("header value is invalid".to_owned()))?;
            headers.insert(name, value);
        }
        let transport = RestTransport::new(
            access_token,
            endpoint(&config.endpoint, true)?,
            headers,
            config.timeout,
            ResolvedErpcClientConfig::http_client()?,
        );
        Ok(Self {
            catalog: CloudCatalogClient::new(transport.clone()),
            credit: CloudCreditClient::new(transport.clone()),
            resources: CloudResourcesClient::new(transport.clone()),
            usage: UsageClient::new(transport),
        })
    }
}

#[derive(Deserialize)]
struct Envelope<T> {
    success: bool,
    message: T,
    #[serde(flatten)]
    _other: HashMap<String, Value>,
}

fn invalid_cloud(resource: &str) -> ErpcError {
    ErpcError::InvalidResponse(format!("ERPC returned an invalid Cloud {resource}"))
}

fn likely_datetime(value: &str) -> bool {
    value.len() >= 20 && value.contains('T') && (value.ends_with('Z') || value.contains('+'))
}
