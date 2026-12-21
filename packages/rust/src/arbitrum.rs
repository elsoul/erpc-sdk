use std::sync::Arc;

use crate::{documented::documented_rpc_client, rpc::HttpJsonRpcTransport};

pub use crate::generated::documented_rpc_methods::ARBITRUM_RPC_METHODS;

/// Arbitrum One service client.
#[derive(Clone)]
pub struct ArbitrumClient {
    /// Arbitrum One JSON-RPC namespace.
    pub rpc: ArbitrumRpcClient,
}

impl ArbitrumClient {
    pub(crate) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            rpc: ArbitrumRpcClient::new(transport),
        }
    }
}

documented_rpc_client! {
    /// Arbitrum One JSON-RPC namespace.
    ArbitrumRpcClient
}
