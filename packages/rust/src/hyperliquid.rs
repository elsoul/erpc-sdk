use std::sync::Arc;

use crate::{documented::documented_rpc_client, rpc::HttpJsonRpcTransport};

pub use crate::generated::documented_rpc_methods::HYPERLIQUID_RPC_METHODS;

/// Hyperliquid `HyperEVM` mainnet service client.
///
/// This client is `HyperEVM`-only (chain ID `999` / `0x3e7`) and treats HYPE as
/// the native gas balance.
#[derive(Clone)]
pub struct HyperliquidClient {
    /// Hyperliquid `HyperEVM` mainnet JSON-RPC namespace.
    pub rpc: HyperliquidRpcClient,
}

impl HyperliquidClient {
    pub(crate) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
        Self {
            rpc: HyperliquidRpcClient::new(transport),
        }
    }
}

documented_rpc_client! {
    /// Hyperliquid `HyperEVM` mainnet JSON-RPC namespace.
    ///
    /// It targets `HyperEVM` mainnet chain ID `999` (`0x3e7`); HYPE is represented
    /// only as the native balance.
    HyperliquidRpcClient
}
