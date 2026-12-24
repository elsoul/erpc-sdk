//! The HTTP transport and the ways to create it.

use std::{sync::atomic::AtomicU64, time::Duration};

use reqwest::{
    Client,
    header::{AUTHORIZATION, HeaderMap, HeaderValue},
};
use url::Url;

use crate::{
    ErpcError, Result,
    config::{hosted_redaction_secrets, redaction_secrets_for_headers},
    generated::documented_rpc_methods::BITCOIN_BATCH_LIMIT,
    shared::http::json_headers,
};

/// Calls in one batch, for a chain that has no limit of its own.
pub(crate) const DEFAULT_BATCH_LIMIT: usize = 256;

/// Configuration for the HTTP JSON-RPC transport.
#[derive(Clone)]
pub struct HttpTransportConfig {
    /// ERPC API key.
    pub api_key: String,
    /// HTTP endpoint, without the API key query parameter.
    pub endpoint: Url,
    /// Extra request headers.
    pub headers: HeaderMap,
    /// Maximum accepted caller batch size.
    pub max_batch_size: usize,
    /// Request timeout.
    pub timeout: Duration,
    /// Configured HTTP client.
    pub client: Client,
}

/// Credential-safe HTTP JSON-RPC transport.
pub struct HttpJsonRpcTransport {
    pub(super) api_key: Option<String>,
    pub(super) endpoint: Url,
    pub(super) headers: HeaderMap,
    pub(super) redaction_secrets: Vec<String>,
    pub(super) max_batch_size: usize,
    pub(super) timeout: Duration,
    pub(super) client: Client,
    pub(super) next_id: AtomicU64,
    pub(super) configured: bool,
    pub(super) namespace: String,
    pub(super) response_policy: ResponsePolicy,
    pub(super) api_key_query: bool,
    pub(super) evm_path: Option<&'static str>,
}

#[derive(Clone, Copy)]
pub(super) enum ResponsePolicy {
    Strict,
    Bitcoin,
}

impl HttpJsonRpcTransport {
    /// Creates a transport. Prefer [`crate::ErpcClient`] for normal use.
    #[must_use]
    pub fn new(config: HttpTransportConfig) -> Self {
        let mut endpoint = config.endpoint;
        let api_key = (!config.api_key.is_empty()).then_some(config.api_key);
        endpoint.set_query(None);
        endpoint.set_fragment(None);
        let redaction_secrets = hosted_redaction_secrets(
            api_key.as_deref().unwrap_or_default(),
            &endpoint,
            &config.headers,
        );
        Self::from_parts(
            api_key,
            endpoint,
            config.headers,
            redaction_secrets,
            config.max_batch_size,
            config.timeout,
            config.client,
            "RPC",
            true,
            ResponsePolicy::Strict,
            true,
        )
    }

    pub(crate) fn new_direct(
        endpoint: Url,
        headers: HeaderMap,
        redaction_secrets: Vec<String>,
        max_batch_size: usize,
        timeout: Duration,
        client: Client,
        namespace: impl Into<String>,
    ) -> Self {
        let redaction_secrets = merge_secrets(redaction_secrets, &headers);
        Self::from_parts(
            None,
            endpoint,
            headers,
            redaction_secrets,
            max_batch_size,
            timeout,
            client,
            namespace,
            true,
            ResponsePolicy::Strict,
            false,
        )
    }

    pub(crate) fn new_direct_bitcoin(
        endpoint: Url,
        headers: HeaderMap,
        redaction_secrets: Vec<String>,
        timeout: Duration,
        client: Client,
        namespace: impl Into<String>,
    ) -> Self {
        let mut transport = Self::new_direct(
            endpoint,
            headers,
            redaction_secrets,
            BITCOIN_BATCH_LIMIT,
            timeout,
            client,
            namespace,
        );
        transport.response_policy = ResponsePolicy::Bitcoin;
        transport
    }

    pub(crate) fn new_bitcoin(
        api_key: String,
        endpoint: Url,
        mut headers: HeaderMap,
        timeout: Duration,
        client: Client,
    ) -> Result<Self> {
        let bearer = format!("Bearer {api_key}");
        let bearer = HeaderValue::from_str(&bearer)
            .map_err(|_| ErpcError::Config("invalid Bitcoin authorization header".to_owned()))?;
        headers.remove(AUTHORIZATION);
        headers.insert(AUTHORIZATION, bearer);
        let redaction_secrets = hosted_redaction_secrets(&api_key, &endpoint, &headers);
        Ok(Self::from_parts(
            Some(api_key),
            endpoint,
            headers,
            redaction_secrets,
            BITCOIN_BATCH_LIMIT,
            timeout,
            client,
            "bitcoin.rpc",
            true,
            ResponsePolicy::Bitcoin,
            false,
        ))
    }

    pub(crate) fn unavailable(
        namespace: impl Into<String>,
        timeout: Duration,
        client: Client,
    ) -> Self {
        let endpoint = Url::parse("http://127.0.0.1/").expect("static unavailable endpoint");
        Self::from_parts(
            None,
            endpoint,
            HeaderMap::new(),
            Vec::new(),
            DEFAULT_BATCH_LIMIT,
            timeout,
            client,
            namespace,
            false,
            ResponsePolicy::Strict,
            false,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn from_parts(
        api_key: Option<String>,
        endpoint: Url,
        headers: HeaderMap,
        redaction_secrets: Vec<String>,
        max_batch_size: usize,
        timeout: Duration,
        client: Client,
        namespace: impl Into<String>,
        configured: bool,
        response_policy: ResponsePolicy,
        api_key_query: bool,
    ) -> Self {
        Self {
            api_key,
            endpoint,
            headers: json_headers(headers),
            redaction_secrets,
            max_batch_size,
            timeout,
            client,
            next_id: AtomicU64::new(1),
            configured,
            namespace: namespace.into(),
            response_policy,
            api_key_query,
            evm_path: None,
        }
    }

    /// Avalanche: sends every call to this path below the endpoint, except a
    /// native method, which has a dot in its name.
    pub(crate) const fn with_evm_path(mut self, path: &'static str) -> Self {
        self.evm_path = Some(path);
        self
    }
}

fn merge_secrets(mut secrets: Vec<String>, headers: &HeaderMap) -> Vec<String> {
    for secret in redaction_secrets_for_headers(headers) {
        if !secrets.contains(&secret) {
            secrets.push(secret);
        }
    }
    secrets
}
