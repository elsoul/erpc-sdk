use std::sync::Arc;

use crate::{documented::documented_rpc_client, rpc::HttpJsonRpcTransport};

pub use crate::generated::documented_rpc_methods::SONEIUM_RPC_METHODS;

/// Soneium mainnet service client.
#[derive(Clone)]
pub struct SoneiumClient {
    /// Soneium mainnet JSON-RPC namespace.
    pub rpc: SoneiumRpcClient,
}

impl SoneiumClient {
    pub(crate) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            rpc: SoneiumRpcClient::new(transport),
        }
    }
}

documented_rpc_client! {
    /// Soneium mainnet JSON-RPC namespace.
    SoneiumRpcClient
}
