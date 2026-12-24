//! A namespace of methods, and the requests it creates.

use std::{fmt, iter::once, marker::PhantomData, sync::Arc};

use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;

use super::{
    transport::HttpJsonRpcTransport,
    types::{RequestOptions, RpcBatchCall, to_params},
    unsent::print_unsent,
};
use crate::{ErpcError, Result, config::origin};

/// An inert typed request. Network I/O begins only when `send` is awaited.
#[must_use = "nothing is sent until you call `send`"]
pub struct PendingRpcRequest<T> {
    transport: Arc<HttpJsonRpcTransport>,
    method: String,
    params: Option<Value>,
    marker: PhantomData<fn() -> T>,
}

impl<T: DeserializeOwned> PendingRpcRequest<T> {
    /// Sends with default options.
    pub async fn send(self) -> Result<T> {
        self.send_with(RequestOptions::default()).await
    }

    /// Sends with cancellation options.
    pub async fn send_with(self, options: RequestOptions) -> Result<T> {
        self.transport
            .request(&self.method, self.params, &options)
            .await
    }
}

impl<T> fmt::Debug for PendingRpcRequest<T> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        print_unsent(formatter, "PendingRpcRequest", once(self.method.as_str()))
    }
}

/// An inert batch request that preserves one caller batch on the wire.
#[must_use = "nothing is sent until you call `send`"]
pub struct PendingRpcBatchRequest {
    transport: Arc<HttpJsonRpcTransport>,
    calls: Vec<RpcBatchCall>,
}

impl PendingRpcBatchRequest {
    /// Sends with default options, and returns the value of each call or the error
    /// of the first call that failed.
    pub async fn send(self) -> Result<Vec<Value>> {
        self.send_with(RequestOptions::default()).await
    }

    /// Sends with cancellation options.
    pub async fn send_with(self, options: RequestOptions) -> Result<Vec<Value>> {
        self.transport.batch(&self.calls, &options).await
    }

    /// Sends the same request with default options, and returns the value or the
    /// error of each call, in the order of the calls.
    ///
    /// The batch itself fails only as a whole, for example with an HTTP error.
    pub async fn send_settled(self) -> Result<Vec<Result<Value>>> {
        self.send_settled_with(RequestOptions::default()).await
    }

    /// [`send_settled`](Self::send_settled) with cancellation options.
    pub async fn send_settled_with(self, options: RequestOptions) -> Result<Vec<Result<Value>>> {
        self.transport.batch_settled(&self.calls, &options).await
    }
}

impl fmt::Debug for PendingRpcBatchRequest {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let methods = self.calls.iter().map(|call| call.method.as_str());
        print_unsent(formatter, "PendingRpcBatchRequest", methods)
    }
}

#[derive(Clone, Copy)]
pub(crate) enum BatchPolicy {
    Any,
    SolanaStandard,
    Unsupported,
}

/// Typed request builder over one JSON-RPC endpoint and parameter mode.
#[derive(Clone)]
pub struct RpcNamespace {
    transport: Arc<HttpJsonRpcTransport>,
    policy: BatchPolicy,
    origin_only: bool,
}

impl RpcNamespace {
    pub(crate) const fn new(transport: Arc<HttpJsonRpcTransport>, policy: BatchPolicy) -> Self {
        Self {
            transport,
            policy,
            origin_only: false,
        }
    }

    /// Any batch, and an endpoint shown without its path, which may hold a
    /// credential.
    pub(crate) const fn origin_only(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            transport,
            policy: BatchPolicy::Any,
            origin_only: true,
        }
    }

    /// Public endpoint without credentials.
    #[must_use]
    pub fn endpoint(&self) -> String {
        let endpoint = self.transport.endpoint();
        if self.origin_only {
            origin(&endpoint).unwrap_or_default()
        } else {
            endpoint
        }
    }

    /// Creates a typed request using wire-compatible method and parameters.
    pub fn request<T: DeserializeOwned>(
        &self,
        method: impl Into<String>,
        params: impl Serialize,
    ) -> Result<PendingRpcRequest<T>> {
        Ok(PendingRpcRequest {
            transport: Arc::clone(&self.transport),
            method: method.into(),
            params: Some(to_params(params)?),
            marker: PhantomData,
        })
    }

    /// Creates a typed parameterless request.
    #[must_use]
    pub fn request_without_params<T: DeserializeOwned>(
        &self,
        method: impl Into<String>,
    ) -> PendingRpcRequest<T> {
        PendingRpcRequest {
            transport: Arc::clone(&self.transport),
            method: method.into(),
            params: None,
            marker: PhantomData,
        }
    }

    /// Alias for arbitrary methods not yet represented by a convenience method.
    pub fn raw<T: DeserializeOwned>(
        &self,
        method: impl Into<String>,
        params: Option<Value>,
    ) -> PendingRpcRequest<T> {
        PendingRpcRequest {
            transport: Arc::clone(&self.transport),
            method: method.into(),
            params,
            marker: PhantomData,
        }
    }

    /// Validates and creates one unsplit batch request.
    pub fn batch(&self, calls: Vec<RpcBatchCall>) -> Result<PendingRpcBatchRequest> {
        self.transport.ensure_configured()?;
        if matches!(self.policy, BatchPolicy::Unsupported) {
            if !calls.is_empty() {
                return Err(ErpcError::BatchPolicy(
                    "This RPC namespace does not support batching".to_owned(),
                ));
            }
        } else if matches!(self.policy, BatchPolicy::SolanaStandard) {
            validate_solana_standard_batch(&calls)?;
        }
        Ok(PendingRpcBatchRequest {
            transport: Arc::clone(&self.transport),
            calls,
        })
    }
}

fn validate_solana_standard_batch(calls: &[RpcBatchCall]) -> Result<()> {
    let heavy = |call: &RpcBatchCall| {
        matches!(
            call.method.as_str(),
            "getPriorityFeeEstimate"
                | "getProgramAccounts"
                | "getProgramAccountsV2"
                | "getTokenLargestAccounts"
        )
    };
    if calls.iter().any(heavy) && !calls.iter().all(heavy) {
        return Err(ErpcError::BatchPolicy(
            "Solana indexed and standard RPC methods cannot share a batch".to_owned(),
        ));
    }
    Ok(())
}
