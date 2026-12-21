use std::sync::Arc;

use crate::{documented::documented_rpc_client, rpc::HttpJsonRpcTransport};

pub use crate::generated::documented_rpc_methods::OPTIMISM_RPC_METHODS;

/// OP Mainnet service client.
#[derive(Clone)]
pub struct OptimismClient {
    /// OP Mainnet JSON-RPC namespace.
    pub rpc: OptimismRpcClient,
}

impl OptimismClient {
    pub(crate) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            rpc: OptimismRpcClient::new(transport),
        }
    }
}

documented_rpc_client! {
    /// OP Mainnet JSON-RPC namespace.
    OptimismRpcClient
}
