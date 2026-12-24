//! Solana JSON-RPC: the standard methods, the extended namespaces, and subscriptions.

mod analytics;
mod das;
mod history;
mod leaders;
mod namespace;
mod notifications;
mod rpc;
mod subscriptions;

use std::sync::Arc;

use crate::{rpc::HttpJsonRpcTransport, subscriptions::WebSocketJsonRpcTransport};

pub use analytics::{
    AnalyticsTimeBound, EpochSummary, ProgramStatsBucket, ProgramStatsOptions, SlotStatsOptions,
    SlotStatsRow, SolanaAnalyticsClient, TopProgramRow, TopProgramsOptions, TpsBucket,
    TpsTimeseriesOptions,
};
pub use das::{
    AssetBatchRequest, AssetListRequest, AssetRequest, IndexedAsset, IndexedAssetList,
    IndexedAssetProof, SolanaDasClient,
};
pub use history::{
    AddressTransaction, AddressTransactionPage, AddressTransactionsOptions, AddressTransfer,
    AddressTransferDirection, AddressTransferFilters, AddressTransferPage, AddressTransferType,
    AddressTransfersOptions, NumericFilter, SolanaHistoryClient,
};
pub use leaders::{
    LeaderSlot, LeaderSlotsResult, PingMeasurement, SolanaLeaderClient, ValidatorInformation,
    ValidatorsInformationOptions, ValidatorsInformationResult,
};
pub use notifications::{
    SolanaAccount, SolanaKeyedAccount, SolanaLogsFilter, SolanaSignatureResult,
    SolanaSlotNotification, SolanaTransactionLogs,
};
pub use rpc::{
    PriorityFeeEstimate, SolanaCommitment, SolanaContext, SolanaContextResult, SolanaEncoding,
    SolanaRpcClient,
};
pub use subscriptions::SolanaSubscriptions;

/// Standard Solana JSON-RPC methods represented by this release.
pub const SOLANA_RPC_METHODS: &[&str] = &[
    "getAccountInfo",
    "getBalance",
    "getBlock",
    "getBlockCommitment",
    "getBlockHeight",
    "getBlockProduction",
    "getBlockTime",
    "getBlocks",
    "getBlocksWithLimit",
    "getClusterNodes",
    "getEpochInfo",
    "getEpochSchedule",
    "getFeeForMessage",
    "getFirstAvailableBlock",
    "getGenesisHash",
    "getHealth",
    "getHighestSnapshotSlot",
    "getIdentity",
    "getInflationGovernor",
    "getInflationRate",
    "getInflationReward",
    "getLargestAccounts",
    "getLatestBlockhash",
    "getLeaderSchedule",
    "getMaxRetransmitSlot",
    "getMaxShredInsertSlot",
    "getMinimumBalanceForRentExemption",
    "getMultipleAccounts",
    "getParsedTransaction",
    "getPriorityFeeEstimate",
    "getProgramAccounts",
    "getProgramAccountsV2",
    "getRecentPerformanceSamples",
    "getRecentPrioritizationFees",
    "getSignatureStatuses",
    "getSignaturesForAddress",
    "getSlot",
    "getSlotLeader",
    "getSlotLeaders",
    "getStakeMinimumDelegation",
    "getSupply",
    "getTokenAccountBalance",
    "getTokenAccountsByDelegate",
    "getTokenAccountsByOwner",
    "getTokenLargestAccounts",
    "getTokenSupply",
    "getTransaction",
    "getTransactionCount",
    "getVersion",
    "getVoteAccounts",
    "isBlockhashValid",
    "minimumLedgerSlot",
    "requestAirdrop",
    "sendTransaction",
    "simulateTransaction",
];

/// Indexed asset RPC methods represented by this release.
pub const SOLANA_DAS_METHODS: &[&str] = &[
    "getAsset",
    "getAssetBatch",
    "getAssetProof",
    "getAssetProofBatch",
    "getAssetsByAuthority",
    "getAssetsByCreator",
    "getAssetsByGroup",
    "getAssetsByOwner",
    "getNftEditions",
    "getSignaturesForAsset",
    "getTokenAccounts",
    "getTokensByDelegate",
    "getTokensByOwner",
    "searchAssets",
];

/// Indexed address history RPC methods represented by this release.
pub const SOLANA_HISTORY_METHODS: &[&str] = &["getTransactionsForAddress", "getTransfersByAddress"];

/// Leader information RPC methods represented by this release.
pub const SOLANA_LEADER_METHODS: &[&str] = &["getLeaderSlots", "getValidatorsInformation"];

/// Analytics RPC methods represented by this release.
pub const SOLANA_ANALYTICS_METHODS: &[&str] = &[
    "jetEpochSummary",
    "jetProgramStats",
    "jetSlotStats",
    "jetTopPrograms",
    "jetTpsTimeseries",
];

/// Solana enhanced WebSocket subscription methods.
pub const SOLANA_ENHANCED_SUBSCRIPTION_METHODS: &[&str] = &[
    "accountSubscribe",
    "accountUnsubscribe",
    "transactionSubscribe",
    "transactionUnsubscribe",
];

/// Standard and extended Solana APIs.
#[derive(Clone)]
pub struct SolanaClient {
    /// Standard Solana JSON-RPC.
    pub rpc: SolanaRpcClient,
    /// Indexed asset RPC using named parameters.
    pub das: SolanaDasClient,
    /// Indexed address history RPC.
    pub history: SolanaHistoryClient,
    /// Leader information RPC. Batching is rejected locally.
    pub leaders: SolanaLeaderClient,
    /// Analytics RPC.
    pub analytics: SolanaAnalyticsClient,
    /// Enhanced WebSocket subscriptions.
    pub subscriptions: SolanaSubscriptions,
}

impl SolanaClient {
    pub(crate) fn new(
        transport: Arc<HttpJsonRpcTransport>,
        websocket: Arc<WebSocketJsonRpcTransport>,
    ) -> Self {
        Self {
            rpc: SolanaRpcClient::new(Arc::clone(&transport)),
            das: SolanaDasClient::new(Arc::clone(&transport)),
            history: SolanaHistoryClient::new(Arc::clone(&transport)),
            leaders: SolanaLeaderClient::new(Arc::clone(&transport)),
            analytics: SolanaAnalyticsClient::new(transport),
            subscriptions: SolanaSubscriptions::new(websocket),
        }
    }
}
