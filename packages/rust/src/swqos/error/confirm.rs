//! Errors of reading the landing status.

/// Landing-status errors.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum ConfirmError {
    /// The RPC request failed.
    #[error("the landing status could not be read: {0}")]
    Rpc(#[from] crate::ErpcError),
    /// The RPC returned a shape the SDK does not understand.
    #[error("the RPC returned an unexpected {method} result")]
    UnexpectedResponse {
        /// RPC method.
        method: &'static str,
    },
}

impl ConfirmError {
    /// One sentence on what to do next.
    #[must_use]
    pub const fn next_step(&self) -> &'static str {
        match self {
            Self::Rpc(_) => "Check the RPC endpoint and API key, then read the status again.",
            Self::UnexpectedResponse { .. } => {
                "Check that the endpoint is a Solana JSON-RPC endpoint."
            }
        }
    }
}
