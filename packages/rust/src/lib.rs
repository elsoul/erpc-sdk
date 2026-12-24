//! Async Rust client for ERPC JSON-RPC, subscriptions, account, usage, and
//! Cloud APIs.

#![warn(unused_crate_dependencies)]

// The crate depends on it only to hold back its version. See `Cargo.toml`.
use yoke_derive as _;

mod account;
mod arbitrum;
mod arc;
mod avalanche;
mod base;
mod bitcoin;
mod bridge;
mod bridge_local;
mod bsc;
mod client;
mod cloud;
mod config;
pub mod dex_catalog;
mod documented;
mod error;
mod ethereum;
mod generated;
mod hyperliquid;
mod kaia;
mod monad;
mod near;
mod optimism;
mod polygon;
mod rest;
mod robinhood;
mod rpc;
mod service;
mod shared;
mod solana;
mod soneium;
mod subscriptions;
mod sui;
mod sui_grpc_web;
mod sui_measure;
mod sui_proto;
mod swap;
#[cfg(feature = "swqos")]
pub mod swqos;
pub mod token_catalog;
pub mod token_rankings;
mod tron;
mod usage;

pub use account::{AccountClient, ErpcPlan, TokenBalance};
pub use arbitrum::{ARBITRUM_RPC_METHODS, ArbitrumClient, ArbitrumRpcClient};
pub use arc::{ARC_RPC_METHODS, ArcClient, ArcRpcClient};
pub use avalanche::{
    AVALANCHE_AVAX_METHODS, AVALANCHE_INDEX_METHODS, AVALANCHE_INFO_METHODS,
    AVALANCHE_P_CHAIN_METHODS, AVALANCHE_PROPOSER_VM_METHODS, AVALANCHE_X_CHAIN_METHODS,
    AvalancheAvaxClient, AvalancheClient, AvalancheIndexClient, AvalancheIndexRpcClient,
    AvalancheInfoClient, AvalanchePChainClient, AvalancheProposerVmClient, AvalancheXChainClient,
};
pub use base::{BASE_RPC_METHODS, BaseClient, BaseRpcClient};
pub use bitcoin::{BITCOIN_RPC_METHODS, BitcoinClient, BitcoinRpcClient};
pub use bridge::{
    BridgeClient, BridgeError, BridgeErrorCode, BridgeResult, MayanEvmUnsignedTransaction,
    MayanSolanaUnsignedTransaction, MayanSwiftV2Allowance, MayanSwiftV2BridgeClient,
    MayanSwiftV2BridgeConfig, MayanSwiftV2Build, MayanSwiftV2BuildRequest, MayanSwiftV2BuildResult,
    MayanSwiftV2BuildUnsignedRequest, MayanSwiftV2BuildValidation, MayanSwiftV2LocalBuildConfig,
    MayanSwiftV2Quote, MayanSwiftV2QuoteRequest, MayanSwiftV2QuoteResult, MayanSwiftV2SourceSwap,
    MayanSwiftV2Status, MayanSwiftV2StatusRequest, MayanSwiftV2StatusResult,
    MayanSwiftV2UnsignedTransaction, create_mayan_swift_v2_bridge_client,
};
pub use bridge_local::{
    MayanSwiftV2LocalBuild, MayanSwiftV2LocalBuildRequest, MayanSwiftV2LocalBuildValidation,
    MayanSwiftV2LocalConstruction, MayanSwiftV2LocalContext, MayanSwiftV2LocalEvmCodeEvidence,
    MayanSwiftV2LocalEvmRpcEvidence, MayanSwiftV2LocalSolanaRpcEvidence,
    MayanSwiftV2LocalSolanaRpcLookupTableEvidence, MayanSwiftV2LocalSourceRpcEvidence,
    MayanSwiftV2LocalSourceSwapInstruction, MayanSwiftV2LocalSourceSwapInstructionAccount,
    MayanSwiftV2LocalSourceSwapPlan, MayanSwiftV2SourceSwapPlan,
};
pub use bsc::{BSC_RPC_METHODS, BscClient, BscRpcClient};
pub use client::ErpcClient;
pub use cloud::{
    CloudCatalogClient, CloudCredit, CloudCreditAlertLevel, CloudCreditClient, CloudOffering,
    CloudOfferingBilling, CloudOfferingCompute, CloudOfferingComputeTenancy, CloudOfferingSolana,
    CloudOfferingSolanaTransport, CloudResource, CloudResourceBillingStatus, CloudResourceKind,
    CloudResourceMode, CloudResourceStatus, CloudResourceStatusBilling, CloudResourcesClient,
    ErpcCloudClient, ErpcCloudClientConfig,
};
pub use config::{
    DEFAULT_ACCOUNT_ENDPOINT, DEFAULT_ARBITRUM_ENDPOINT, DEFAULT_ARC_ENDPOINT,
    DEFAULT_AVALANCHE_ENDPOINT, DEFAULT_BASE_ENDPOINT, DEFAULT_BSC_ENDPOINT, DEFAULT_ENDPOINT,
    DEFAULT_HYPERLIQUID_ENDPOINT, DEFAULT_KAIA_ENDPOINT, DEFAULT_MONAD_ENDPOINT,
    DEFAULT_NEAR_ENDPOINT, DEFAULT_OPTIMISM_ENDPOINT, DEFAULT_POLYGON_ENDPOINT,
    DEFAULT_ROBINHOOD_ENDPOINT, DEFAULT_SONEIUM_ENDPOINT, DEFAULT_SUI_ENDPOINT, DEFAULT_TIMEOUT,
    DEFAULT_TRON_ENDPOINT, DEFAULT_USER_ENDPOINT, ErpcClientConfig, RpcEndpointConfig,
    SuiGrpcWebEndpointConfig,
};
pub use dex_catalog::{
    DEX_ALIASES, DEX_CATALOG_AS_OF_DATE, DEX_CATALOG_CONTENT_DIGEST, DEX_CATALOG_VERSION,
    DEX_CHAIN_IDS, DEX_DEPLOYMENTS, DexAlias, DexChainId, DexDeployment,
    ListPoolDefinitionsOptions, NATIVE_WRAP_DEFINITIONS, NativeWrapDefinition, POOL_DEFINITIONS,
    PoolAdapter, PoolDefinition, dexes, find_pool_definition_by_address,
    find_pool_definitions_by_pair, get_dex_deployment, get_native_wrap_definition,
    get_pool_definition, list_pool_definitions, pools,
};
pub use error::{ErpcError, ErpcErrorCode, JsonRpcErrorObject, Result};
pub use ethereum::{
    ETHEREUM_RPC_METHODS, ETHEREUM_SUBSCRIPTION_METHODS, EthereumClient, EthereumRpcClient,
    EthereumSubscriptions,
};
pub use generated::documented_rpc_methods::{
    AVALANCHE_EXTRA_RPC_METHODS, ETHEREUM_EXTRA_RPC_METHODS,
};
pub use generated::sui_rpc_v2;
pub use hyperliquid::{HYPERLIQUID_RPC_METHODS, HyperliquidClient, HyperliquidRpcClient};
pub use kaia::{KAIA_RPC_METHODS, KaiaClient, KaiaRpcClient};
pub use monad::{MONAD_RPC_METHODS, MonadClient, MonadRpcClient};
pub use near::{
    NEAR_RPC_METHODS, NearAccessKeyReference, NearAccountView, NearBlockHeader, NearBlockId,
    NearBlockReference, NearBlockView, NearChunkReference, NearClient, NearEpochReference,
    NearFinality, NearNodeVersion, NearRpcClient, NearStatus, NearSyncInfo,
    NearTransactionReference, NearWaitUntil,
};
pub use optimism::{OPTIMISM_RPC_METHODS, OptimismClient, OptimismRpcClient};
pub use polygon::{POLYGON_RPC_METHODS, PolygonClient, PolygonRpcClient};
pub use robinhood::{ROBINHOOD_RPC_METHODS, RobinhoodClient, RobinhoodRpcClient};
pub use rpc::{
    HttpJsonRpcTransport, HttpTransportConfig, JsonRpcId, PendingRpcBatchRequest,
    PendingRpcRequest, RequestOptions, RpcBatchCall, RpcNamespace,
};
pub use solana::{
    AddressTransaction, AddressTransactionPage, AddressTransactionsOptions, AddressTransfer,
    AddressTransferDirection, AddressTransferFilters, AddressTransferPage, AddressTransferType,
    AddressTransfersOptions, AnalyticsTimeBound, AssetBatchRequest, AssetListRequest, AssetRequest,
    EpochSummary, IndexedAsset, IndexedAssetList, IndexedAssetProof, LeaderSlot, LeaderSlotsResult,
    NumericFilter, PingMeasurement, PriorityFeeEstimate, ProgramStatsBucket, ProgramStatsOptions,
    SOLANA_ANALYTICS_METHODS, SOLANA_DAS_METHODS, SOLANA_ENHANCED_SUBSCRIPTION_METHODS,
    SOLANA_HISTORY_METHODS, SOLANA_LEADER_METHODS, SOLANA_RPC_METHODS, SlotStatsOptions,
    SlotStatsRow, SolanaAccount, SolanaAnalyticsClient, SolanaClient, SolanaCommitment,
    SolanaContext, SolanaContextResult, SolanaDasClient, SolanaEncoding, SolanaHistoryClient,
    SolanaKeyedAccount, SolanaLeaderClient, SolanaLogsFilter, SolanaRpcClient,
    SolanaSignatureResult, SolanaSlotNotification, SolanaSubscriptions, SolanaTransactionLogs,
    TopProgramRow, TopProgramsOptions, TpsBucket, TpsTimeseriesOptions, ValidatorInformation,
    ValidatorsInformationOptions, ValidatorsInformationResult,
};
pub use soneium::{SONEIUM_RPC_METHODS, SoneiumClient, SoneiumRpcClient};
pub use subscriptions::{RpcNotification, RpcSubscription, SubscriptionId};
pub use sui::{
    PendingSuiGrpcWebRequest, SUI_GRPC_WEB_CONTENT_TYPE, SUI_GRPC_WEB_METHODS, SuiBalance,
    SuiClient, SuiGrpcWebClient, SuiObjectSummary, SuiServiceInfo,
};
pub use swap::{
    EvmBlockSnapshot, EvmUnsignedTransaction, ExactInputQuoteRequest, ExactInputQuoteResult,
    ExactInputSwapPathEntry, ExactInputSwapPreparation, ExactInputSwapRequest,
    ExactInputSwapSimulation, PrepareExactInputSwapRequest, PrepareExactInputSwapResult, QuoteFee,
    SimulateExactInputSwapResult, SwapAllowance, SwapClient, SwapExecutionError,
    SwapExecutionErrorCode, SwapExecutionResult, SwapFreshness, SwapPathEntry, SwapPreparation,
    SwapQuoteError, SwapQuoteErrorCode, SwapQuoteRequest, SwapResult, SwapSimulation,
};
pub use token_catalog::{
    TOKEN_ALIASES, TOKEN_ASSETS, TOKEN_CATALOG_AS_OF_DATE, TOKEN_CATALOG_CONTENT_DIGEST,
    TOKEN_CATALOG_VERSION, TOKEN_CHAIN_IDS, TOKEN_DEPLOYMENTS, TokenAlias, TokenAsset,
    TokenChainId, TokenDeployment, TokenRepresentationKind, TokenStandard, TokenStatus,
    find_token_deployment_by_address, find_token_deployments_by_symbol,
    get_native_token_deployment, get_token_asset, get_token_deployment, list_token_deployments,
    token_chain_ids, tokens,
};
pub use token_rankings::{
    TOKEN_RANKINGS, TOKEN_RANKINGS_AS_OF, TOKEN_RANKINGS_CONTENT_DIGEST, TOKEN_RANKINGS_COVERAGE,
    TOKEN_RANKINGS_METADATA, TOKEN_RANKINGS_METRIC, TOKEN_RANKINGS_SCHEMA_VERSION,
    TOKEN_RANKINGS_SOURCE_IDS, TOKEN_RANKINGS_STATUS, TokenRanking, TokenRankingCoverage,
    TokenRankingMetadata, list_token_rankings,
};
pub use tokio_util::sync::CancellationToken;
pub use tron::{
    PendingTronHttpRequest, TRON_RPC_METHODS, TronClient, TronRpcClient, TronWalletClient,
    TronWalletSolidityClient,
};
pub use usage::{
    MonthlyApiKeyChainUsage, MonthlyApiKeyMethodUsage, MonthlyApiKeyUsage, MonthlyApiKeyUsageEntry,
    MonthlyApiKeyUsageParams, UsageClient,
};

// The examples of the README are tests too. Some of them need the feature.
#[cfg(all(doctest, feature = "swqos"))]
#[doc = include_str!("../README.md")]
struct Readme;
