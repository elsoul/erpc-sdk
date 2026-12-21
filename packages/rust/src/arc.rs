use std::sync::Arc;

use crate::{documented::documented_rpc_client, rpc::HttpJsonRpcTransport};

pub use crate::generated::documented_rpc_methods::ARC_RPC_METHODS;

/// Arc service client.
#[derive(Clone)]
pub struct ArcClient {
    /// Arc JSON-RPC namespace.
    pub rpc: ArcRpcClient,
}

impl ArcClient {
    pub(crate) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            rpc: ArcRpcClient::new(transport),
        }
    }
}

documented_rpc_client! {
    /// Arc JSON-RPC namespace.
    ///
    /// Arc native USDC balances are returned in 18-decimal base units. The
    /// official ERC-20 view uses 6 decimals over the same underlying balance.
    /// This namespace returns both wire values unchanged and does not expose a
    /// token, wrapper, or native-sentinel registry.
    ///
    /// Arc Mainnet's documented chain ID is `5042` (`0x13b2`). A configured
    /// endpoint's response is passed through unchanged, so a testnet response
    /// such as `0x4cef52` is never relabeled as Mainnet.
    ArcRpcClient
}
