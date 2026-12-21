use std::sync::Arc;

use crate::{documented::documented_rpc_client, rpc::HttpJsonRpcTransport};

pub use crate::generated::documented_rpc_methods::POLYGON_RPC_METHODS;

/// Polygon `PoS` mainnet service client.
#[derive(Clone)]
pub struct PolygonClient {
    /// Polygon `PoS` mainnet JSON-RPC namespace.
    pub rpc: PolygonRpcClient,
}

impl PolygonClient {
    pub(crate) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            rpc: PolygonRpcClient::new(transport),
        }
    }
}

documented_rpc_client! {
    /// Polygon `PoS` mainnet JSON-RPC namespace.
    PolygonRpcClient
}
