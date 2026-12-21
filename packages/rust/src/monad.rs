use std::sync::Arc;

use crate::{documented::documented_rpc_client, rpc::HttpJsonRpcTransport};

pub use crate::generated::documented_rpc_methods::MONAD_RPC_METHODS;

/// Monad mainnet service client.
#[derive(Clone)]
pub struct MonadClient {
    /// Monad mainnet JSON-RPC namespace.
    pub rpc: MonadRpcClient,
}

impl MonadClient {
    pub(crate) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            rpc: MonadRpcClient::new(transport),
        }
    }
}

documented_rpc_client! {
    /// Monad mainnet JSON-RPC namespace.
    MonadRpcClient
}
