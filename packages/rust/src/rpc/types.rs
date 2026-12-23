//! Identifiers, calls and options of a JSON-RPC request.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::{ErpcError, Result};

/// JSON-RPC request or response identifier.
#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(untagged)]
pub enum JsonRpcId {
    /// Numeric identifier used by the built-in transports.
    Number(u64),
    /// String identifier accepted from compatible servers.
    String(String),
}

impl std::fmt::Display for JsonRpcId {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Number(id) => id.fmt(formatter),
            Self::String(id) => id.fmt(formatter),
        }
    }
}

/// One call in an unsplit JSON-RPC batch.
#[derive(Clone, Debug, Serialize)]
pub struct RpcBatchCall {
    /// Wire-compatible JSON-RPC method name.
    pub method: String,
    /// Positional array or named object parameters.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<Value>,
}

impl RpcBatchCall {
    /// Creates a call and serializes its parameters.
    pub fn new(method: impl Into<String>, params: impl Serialize) -> Result<Self> {
        Ok(Self {
            method: method.into(),
            params: Some(to_params(params)?),
        })
    }

    /// Creates a parameterless call.
    #[must_use]
    pub fn without_params(method: impl Into<String>) -> Self {
        Self {
            method: method.into(),
            params: None,
        }
    }
}

pub(crate) fn to_params(params: impl Serialize) -> Result<Value> {
    serde_json::to_value(params)
        .map_err(|_| ErpcError::Config("RPC parameters could not be serialized".to_owned()))
}

/// Per-request cancellation options.
#[derive(Clone, Debug, Default)]
pub struct RequestOptions {
    /// Cancellation token observed while connecting and awaiting a response.
    pub cancellation: Option<CancellationToken>,
}
