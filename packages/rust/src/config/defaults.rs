//! Default endpoints and the default timeout.

use std::time::Duration;

/// Default JSON-RPC endpoint.
pub const DEFAULT_ENDPOINT: &str = "https://edge.erpc.global";
/// Default Avalanche JSON-RPC endpoint.
pub const DEFAULT_AVALANCHE_ENDPOINT: &str = "https://ava-rpc.erpc.global";
/// Default account endpoint.
pub const DEFAULT_ACCOUNT_ENDPOINT: &str = "https://solana-rpc.erpc.global";
/// Default user and Cloud endpoint.
pub const DEFAULT_USER_ENDPOINT: &str = "https://user-api.erpc.global";
/// Default Base JSON-RPC endpoint.
pub const DEFAULT_BASE_ENDPOINT: &str = "https://base.erpc.global";
/// Default Arbitrum One JSON-RPC endpoint.
pub const DEFAULT_ARBITRUM_ENDPOINT: &str = "https://arbitrum.erpc.global";
/// Default Polygon `PoS` mainnet JSON-RPC endpoint.
pub const DEFAULT_POLYGON_ENDPOINT: &str = "https://polygon.erpc.global";
/// Default BNB Smart Chain mainnet JSON-RPC endpoint.
pub const DEFAULT_BSC_ENDPOINT: &str = "https://bsc.erpc.global";
/// Default OP Mainnet JSON-RPC endpoint.
pub const DEFAULT_OPTIMISM_ENDPOINT: &str = "https://optimism.erpc.global";
/// Default Kaia mainnet JSON-RPC endpoint.
pub const DEFAULT_KAIA_ENDPOINT: &str = "https://kaia.erpc.global";
/// Default Soneium mainnet JSON-RPC endpoint.
pub const DEFAULT_SONEIUM_ENDPOINT: &str = "https://soneium.erpc.global";
/// Default Monad mainnet JSON-RPC endpoint.
pub const DEFAULT_MONAD_ENDPOINT: &str = "https://monad.erpc.global";
/// Default Hyperliquid `HyperEVM` mainnet JSON-RPC endpoint.
pub const DEFAULT_HYPERLIQUID_ENDPOINT: &str = "https://hyperliquid.erpc.global";
/// Default Arc mainnet JSON-RPC endpoint.
pub const DEFAULT_ARC_ENDPOINT: &str = "https://arc.erpc.global";
/// Default Robinhood Chain Public Mainnet JSON-RPC endpoint.
pub const DEFAULT_ROBINHOOD_ENDPOINT: &str = "https://robinhood.erpc.global";
/// Default NEAR mainnet JSON-RPC endpoint.
pub const DEFAULT_NEAR_ENDPOINT: &str = "https://near.erpc.global";
/// Default TRON mainnet JSON-RPC endpoint.
pub const DEFAULT_TRON_ENDPOINT: &str = "https://tron.erpc.global";
/// Default Sui mainnet binary gRPC-Web endpoint.
pub const DEFAULT_SUI_ENDPOINT: &str = "https://sui.erpc.global";
/// Default request and connection-establishment timeout.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
