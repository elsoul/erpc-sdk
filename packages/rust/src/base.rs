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
}

impl BaseClient {
    pub(crate) const fn new(
        transport: Arc<HttpJsonRpcTransport>,
        websocket: Arc<WebSocketJsonRpcTransport>,
    ) -> Self {
        Self {
            rpc: BaseRpcClient::new(transport, EthereumSubscriptions::new(websocket)),
        }
    }

    /// Base WebSocket subscriptions, the same kind Ethereum has.
    ///
    /// A method, because a second public field would break code that names every
    /// field of this struct.
    #[must_use]
    pub const fn subscriptions(&self) -> &EthereumSubscriptions {
        &self.rpc.subscriptions
    }
}

documented_rpc_client! {
    /// Base JSON-RPC namespace.
    BaseRpcClient { subscriptions: EthereumSubscriptions }
}
