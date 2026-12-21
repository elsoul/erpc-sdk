use std::sync::Arc;

use crate::{documented::documented_rpc_client, rpc::HttpJsonRpcTransport};

pub use crate::generated::documented_rpc_methods::KAIA_RPC_METHODS;

/// Kaia Mainnet service client.
#[derive(Clone)]
pub struct KaiaClient {
    /// Kaia Mainnet JSON-RPC namespace.
    pub rpc: KaiaRpcClient,
}

impl KaiaClient {
    pub(crate) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            rpc: KaiaRpcClient::new(transport),
        }
    }
}

documented_rpc_client! {
    /// Kaia Mainnet JSON-RPC namespace.
    KaiaRpcClient
}
