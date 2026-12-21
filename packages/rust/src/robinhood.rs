use std::sync::Arc;

use crate::{documented::documented_rpc_client, rpc::HttpJsonRpcTransport};

pub use crate::generated::documented_rpc_methods::ROBINHOOD_RPC_METHODS;

/// Robinhood Chain Public Mainnet service client.
///
/// Public Mainnet uses chain ID 4663 (`0x1237`) and native ETH gas.
#[derive(Clone)]
pub struct RobinhoodClient {
    /// Robinhood Chain Public Mainnet JSON-RPC namespace.
    pub rpc: RobinhoodRpcClient,
}

impl RobinhoodClient {
    pub(crate) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            rpc: RobinhoodRpcClient::new(transport),
        }
    }
}

documented_rpc_client! {
    /// Robinhood Chain Public Mainnet JSON-RPC namespace.
    ///
    /// Native ETH balances and call results remain raw JSON-RPC hex strings.
    RobinhoodRpcClient
}
