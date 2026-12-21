use std::sync::Arc;

use crate::{documented::documented_rpc_client, rpc::HttpJsonRpcTransport};

pub use crate::generated::documented_rpc_methods::BSC_RPC_METHODS;

/// BNB Smart Chain service client.
#[derive(Clone)]
pub struct BscClient {
    /// BNB Smart Chain JSON-RPC namespace.
    pub rpc: BscRpcClient,
}

impl BscClient {
    pub(crate) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            rpc: BscRpcClient::new(transport),
        }
    }
}

documented_rpc_client! {
    /// BNB Smart Chain JSON-RPC namespace.
    BscRpcClient
}
