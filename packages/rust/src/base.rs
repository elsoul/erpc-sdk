use std::sync::Arc;

use crate::{
    documented::documented_rpc_client, ethereum::EthereumSubscriptions, rpc::HttpJsonRpcTransport,
    subscriptions::WebSocketJsonRpcTransport,
};

pub use crate::generated::documented_rpc_methods::BASE_RPC_METHODS;

/// Base JSON-RPC and subscriptions.
#[derive(Clone)]
pub struct BaseClient {
    /// Base JSON-RPC namespace.
    pub rpc: BaseRpcClient,
    /// Base WebSocket subscriptions, the same kind Ethereum has.
    pub subscriptions: EthereumSubscriptions,
}

impl BaseClient {
    pub(crate) const fn new(
        transport: Arc<HttpJsonRpcTransport>,
        websocket: Arc<WebSocketJsonRpcTransport>,
    ) -> Self {
        Self {
            rpc: BaseRpcClient::new(transport),
            subscriptions: EthereumSubscriptions::new(websocket),
        }
    }
}

documented_rpc_client! {
    /// Base JSON-RPC namespace.
    BaseRpcClient
}
