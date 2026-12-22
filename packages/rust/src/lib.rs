//! Async Rust client for ERPC JSON-RPC, subscriptions, account, usage, and
//! Cloud APIs.

mod account;
mod arbitrum;
mod arc;
mod avalanche;
mod base;
mod bitcoin;
mod bridge;
mod bridge_local;
mod bsc;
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
    MayanSwiftV2LocalConstruction, MayanSwiftV2LocalContext, MayanSwiftV2LocalEvmRpcEvidence,
    MayanSwiftV2LocalSolanaRpcEvidence, MayanSwiftV2LocalSolanaRpcLookupTableEvidence,
    MayanSwiftV2LocalSourceRpcEvidence, MayanSwiftV2LocalSourceSwapInstruction,
    MayanSwiftV2LocalSourceSwapInstructionAccount, MayanSwiftV2LocalSourceSwapPlan,
    MayanSwiftV2SourceSwapPlan,
};
pub use bsc::{BSC_RPC_METHODS, BscClient, BscRpcClient};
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
    SlotStatsRow, SolanaAnalyticsClient, SolanaClient, SolanaCommitment, SolanaContext,
    SolanaContextResult, SolanaDasClient, SolanaEncoding, SolanaHistoryClient, SolanaLeaderClient,
    SolanaRpcClient, SolanaSubscriptions, TopProgramRow, TopProgramsOptions, TpsBucket,
    TpsTimeseriesOptions, ValidatorInformation, ValidatorsInformationOptions,
    ValidatorsInformationResult,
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

use std::sync::Arc;

use config::{ResolvedErpcClientConfig, ResolvedRpcEndpoint, endpoint_with_path, websocket_url};
use generated::documented_rpc_methods::{
    ARBITRUM_BATCH_LIMIT, ARC_BATCH_LIMIT, BASE_BATCH_LIMIT, BSC_BATCH_LIMIT,
    HYPERLIQUID_BATCH_LIMIT, KAIA_BATCH_LIMIT, MONAD_BATCH_LIMIT, NEAR_BATCH_LIMIT,
    OPTIMISM_BATCH_LIMIT, POLYGON_BATCH_LIMIT, ROBINHOOD_BATCH_LIMIT, SONEIUM_BATCH_LIMIT,
    TRON_BATCH_LIMIT,
};
use rest::RestTransport;
use subscriptions::WebSocketJsonRpcTransport;

fn legacy_rpc_transport(
    resolved: &ResolvedErpcClientConfig,
    endpoint: url::Url,
    client: &reqwest::Client,
    namespace: &str,
) -> Arc<HttpJsonRpcTransport> {
    Arc::new(hosted_transport(resolved, endpoint, client, namespace))
}

fn hosted_transport(
    resolved: &ResolvedErpcClientConfig,
    endpoint: url::Url,
    client: &reqwest::Client,
    namespace: &str,
) -> HttpJsonRpcTransport {
    resolved.api_key.as_ref().map_or_else(
        || HttpJsonRpcTransport::unavailable(namespace, resolved.timeout, client.clone()),
        |api_key| {
            HttpJsonRpcTransport::new(HttpTransportConfig {
                api_key: api_key.clone(),
                endpoint,
                headers: resolved.headers.clone(),
                max_batch_size: 256,
                timeout: resolved.timeout,
                client: client.clone(),
            })
        },
    )
}

fn direct_rpc_transport(
    endpoint: &ResolvedRpcEndpoint,
    client: &reqwest::Client,
    namespace: &str,
    timeout: std::time::Duration,
) -> Arc<HttpJsonRpcTransport> {
    Arc::new(HttpJsonRpcTransport::new_direct(
        endpoint.http_url.clone(),
        endpoint.headers.clone(),
        endpoint.redaction_secrets.clone(),
        256,
        timeout,
        client.clone(),
        namespace,
    ))
}

fn bitcoin_rpc_transport(
    resolved: &ResolvedErpcClientConfig,
    client: &reqwest::Client,
    direct_client: &reqwest::Client,
) -> Result<Arc<HttpJsonRpcTransport>> {
    if let Some(endpoint) = &resolved.bitcoin_rpc {
        return Ok(Arc::new(HttpJsonRpcTransport::new_direct_bitcoin(
            endpoint.http_url.clone(),
            endpoint.headers.clone(),
            endpoint.redaction_secrets.clone(),
            resolved.timeout,
            direct_client.clone(),
            "bitcoin.rpc",
        )));
    }
    if let Some(api_key) = &resolved.api_key {
        return Ok(Arc::new(HttpJsonRpcTransport::new_bitcoin(
            api_key.clone(),
            endpoint_with_path(&resolved.endpoint, "/bitcoin"),
            resolved.headers.clone(),
            resolved.timeout,
            direct_client.clone(),
        )?));
    }
    Ok(Arc::new(HttpJsonRpcTransport::unavailable(
        "bitcoin.rpc",
        resolved.timeout,
        client.clone(),
    )))
}

/// Transport of a documented chain: its own batch limit, and no redirects.
fn documented_rpc_transport(
    resolved: &ResolvedErpcClientConfig,
    direct: Option<&ResolvedRpcEndpoint>,
    hosted_endpoint: &url::Url,
    client: &reqwest::Client,
    namespace: &str,
    max_batch_size: usize,
) -> Arc<HttpJsonRpcTransport> {
    let timeout = resolved.timeout;
    let client = client.clone();
    Arc::new(if let Some(endpoint) = direct {
        HttpJsonRpcTransport::new_direct(
            endpoint.http_url.clone(),
            endpoint.headers.clone(),
            endpoint.redaction_secrets.clone(),
            max_batch_size,
            timeout,
            client,
            namespace,
        )
    } else if let Some(api_key) = &resolved.api_key {
        HttpJsonRpcTransport::new(HttpTransportConfig {
            api_key: api_key.clone(),
            endpoint: hosted_endpoint.clone(),
            headers: resolved.headers.clone(),
            max_batch_size,
            timeout,
            client,
        })
    } else {
        HttpJsonRpcTransport::unavailable(namespace, timeout, client)
    })
}

fn sui_grpc_web_transport(
    resolved: &ResolvedErpcClientConfig,
    client: &reqwest::Client,
    direct_client: &reqwest::Client,
) -> Result<Arc<sui_grpc_web::SuiGrpcWebTransport>> {
    if let Some(endpoint) = &resolved.sui_grpc_web {
        return Ok(Arc::new(sui_grpc_web::SuiGrpcWebTransport::new_direct(
            endpoint.base_url.clone(),
            endpoint.headers.clone(),
            resolved.timeout,
            direct_client.clone(),
        )));
    }
    if let Some(api_key) = &resolved.api_key {
        return Ok(Arc::new(sui_grpc_web::SuiGrpcWebTransport::new_hosted(
            api_key.clone(),
            resolved.sui_endpoint.clone(),
            resolved.headers.clone(),
            resolved.timeout,
            direct_client.clone(),
        )?));
    }
    Ok(Arc::new(sui_grpc_web::SuiGrpcWebTransport::unavailable(
        resolved.timeout,
        client.clone(),
    )))
}

fn websocket_transport(
    resolved: &ResolvedErpcClientConfig,
    direct: Option<&ResolvedRpcEndpoint>,
    legacy_endpoint: &url::Url,
    legacy_path: &str,
    namespace: &str,
) -> Result<WebSocketJsonRpcTransport> {
    if let Some(endpoint) = direct {
        return Ok(if let Some(websocket_url) = &endpoint.websocket_url {
            WebSocketJsonRpcTransport::new_direct(
                websocket_url.clone(),
                endpoint.redaction_secrets.clone(),
                resolved.timeout,
                namespace,
            )
        } else {
            WebSocketJsonRpcTransport::unavailable(namespace, resolved.timeout)
        });
    }
    if let Some(api_key) = &resolved.api_key {
        return Ok(WebSocketJsonRpcTransport::new(
            websocket_url(legacy_endpoint, api_key, legacy_path)?,
            resolved.timeout,
        ));
    }
    Ok(WebSocketJsonRpcTransport::unavailable(
        namespace,
        resolved.timeout,
    ))
}

fn avalanche_index_transports(
    resolved: &ResolvedErpcClientConfig,
    client: &reqwest::Client,
) -> avalanche::AvalancheIndexTransports {
    let index_transport = |path| {
        legacy_rpc_transport(
            resolved,
            endpoint_with_path(&resolved.avalanche_endpoint, path),
            client,
            "avalanche.index",
        )
    };
    avalanche::AvalancheIndexTransports {
        c_chain_blocks: index_transport("/ava/ext/index/C/block"),
        p_chain_blocks: index_transport("/ava/ext/index/P/block"),
        x_chain_blocks: index_transport("/ava/ext/index/X/block"),
        x_chain_transactions: index_transport("/ava/ext/index/X/tx"),
    }
}

/// A configured ERPC client containing all public service clients.
#[derive(Clone)]
pub struct ErpcClient {
    /// Account and token balance API.
    pub account: AccountClient,
    /// Arbitrum One HTTP JSON-RPC.
    pub arbitrum: ArbitrumClient,
    /// Avalanche C-Chain, native-chain, Index API, and subscriptions.
    pub avalanche: AvalancheClient,
    /// BNB Smart Chain mainnet HTTP JSON-RPC.
    pub bsc: BscClient,
    /// Arc mainnet HTTP JSON-RPC.
    pub arc: ArcClient,
    /// Base JSON-RPC and subscriptions.
    pub base: BaseClient,
    /// Bitcoin Core HTTP JSON-RPC.
    pub bitcoin: BitcoinClient,
    /// Standard Ethereum JSON-RPC and subscriptions.
    pub ethereum: EthereumClient,
    /// Kaia mainnet HTTP JSON-RPC.
    pub kaia: KaiaClient,
    /// Hyperliquid `HyperEVM` mainnet HTTP JSON-RPC.
    pub hyperliquid: HyperliquidClient,
    /// Monad mainnet HTTP JSON-RPC.
    pub monad: MonadClient,
    /// OP Mainnet HTTP JSON-RPC.
    pub optimism: OptimismClient,
    /// Robinhood Chain Public Mainnet HTTP JSON-RPC.
    pub robinhood: RobinhoodClient,
    /// Standard and extended Solana JSON-RPC and subscriptions.
    pub solana: SolanaClient,
    /// Polygon `PoS` mainnet HTTP JSON-RPC.
    pub polygon: PolygonClient,
    /// Soneium mainnet HTTP JSON-RPC.
    pub soneium: SoneiumClient,
    /// RPC-backed exact-input DEX quote client.
    pub swap: SwapClient,
    /// Monthly API key usage API.
    pub usage: UsageClient,
    /// NEAR mainnet HTTP JSON-RPC.
    pub near: NearClient,
    /// TRON mainnet HTTP JSON-RPC and wallet HTTP API.
    pub tron: TronClient,
    /// Sui mainnet binary gRPC-Web.
    pub sui: SuiClient,
}

impl ErpcClient {
    /// Creates a client after validating all configuration.
    #[allow(clippy::too_many_lines)]
    pub fn new(config: ErpcClientConfig) -> Result<Self> {
        let resolved = ResolvedErpcClientConfig::try_from(config)?;
        let http = ResolvedErpcClientConfig::http_client()?;
        let direct_http = ResolvedErpcClientConfig::direct_http_client()?;
        let documented = |direct: &Option<ResolvedRpcEndpoint>, hosted, namespace, limit| {
            documented_rpc_transport(
                &resolved,
                direct.as_ref(),
                hosted,
                &direct_http,
                namespace,
                limit,
            )
        };
        let base_transport = documented(
            &resolved.base_rpc,
            &resolved.base_endpoint,
            "base.rpc",
            BASE_BATCH_LIMIT,
        );
        let arbitrum_transport = documented(
            &resolved.arbitrum_rpc,
            &resolved.arbitrum_endpoint,
            "arbitrum.rpc",
            ARBITRUM_BATCH_LIMIT,
        );
        let polygon_transport = documented(
            &resolved.polygon_rpc,
            &resolved.polygon_endpoint,
            "polygon.rpc",
            POLYGON_BATCH_LIMIT,
        );
        let bsc_transport = documented(
            &resolved.bsc_rpc,
            &resolved.bsc_endpoint,
            "bsc.rpc",
            BSC_BATCH_LIMIT,
        );
        let optimism_transport = documented(
            &resolved.optimism_rpc,
            &resolved.optimism_endpoint,
            "optimism.rpc",
            OPTIMISM_BATCH_LIMIT,
        );
        let kaia_transport = documented(
            &resolved.kaia_rpc,
            &resolved.kaia_endpoint,
            "kaia.rpc",
            KAIA_BATCH_LIMIT,
        );
        let soneium_transport = documented(
            &resolved.soneium_rpc,
            &resolved.soneium_endpoint,
            "soneium.rpc",
            SONEIUM_BATCH_LIMIT,
        );
        let monad_transport = documented(
            &resolved.monad_rpc,
            &resolved.monad_endpoint,
            "monad.rpc",
            MONAD_BATCH_LIMIT,
        );
        let hyperliquid_transport = documented(
            &resolved.hyperliquid_rpc,
            &resolved.hyperliquid_endpoint,
            "hyperliquid.rpc",
            HYPERLIQUID_BATCH_LIMIT,
        );
        let arc_transport = documented(
            &resolved.arc_rpc,
            &resolved.arc_endpoint,
            "arc.rpc",
            ARC_BATCH_LIMIT,
        );
        let robinhood_transport = documented(
            &resolved.robinhood_rpc,
            &resolved.robinhood_endpoint,
            "robinhood.rpc",
            ROBINHOOD_BATCH_LIMIT,
        );
        let near_transport = documented(
            &resolved.near_rpc,
            &resolved.near_endpoint,
            "near.rpc",
            NEAR_BATCH_LIMIT,
        );
        let tron_transport = documented(
            &resolved.tron_rpc,
            &resolved.tron_endpoint,
            "tron.rpc",
            TRON_BATCH_LIMIT,
        );
        // With only the JSON-RPC URL of a caller's node, the wallet calls stay
        // unconfigured: the hosted endpoint would be a different target.
        let tron_http = if resolved.tron_rpc.is_some() && resolved.tron_http.is_none() {
            Arc::new(HttpJsonRpcTransport::unavailable(
                "tron.wallet",
                resolved.timeout,
                direct_http.clone(),
            ))
        } else {
            documented(
                &resolved.tron_http,
                &resolved.tron_endpoint,
                "tron.wallet",
                TRON_BATCH_LIMIT,
            )
        };
        let sui_transport = sui_grpc_web_transport(&resolved, &http, &direct_http)?;
        let bitcoin_transport = bitcoin_rpc_transport(&resolved, &http, &direct_http)?;
        let solana_transport = resolved.solana_rpc.as_ref().map_or_else(
            || legacy_rpc_transport(&resolved, resolved.endpoint.clone(), &http, "solana.rpc"),
            |endpoint| direct_rpc_transport(endpoint, &direct_http, "solana.rpc", resolved.timeout),
        );
        let ethereum_transport = resolved.ethereum_rpc.as_ref().map_or_else(
            || {
                legacy_rpc_transport(
                    &resolved,
                    endpoint_with_path(&resolved.endpoint, "/eth"),
                    &http,
                    "ethereum.rpc",
                )
            },
            |endpoint| {
                direct_rpc_transport(endpoint, &direct_http, "ethereum.rpc", resolved.timeout)
            },
        );
        let avalanche_c_transport = resolved.avalanche_c_rpc.as_ref().map_or_else(
            || {
                let transport = hosted_transport(
                    &resolved,
                    endpoint_with_path(&resolved.avalanche_endpoint, "/ava"),
                    &http,
                    "avalanche.rpc",
                );
                Arc::new(transport.with_evm_path("/ext/bc/C/rpc"))
            },
            |endpoint| {
                direct_rpc_transport(endpoint, &direct_http, "avalanche.rpc", resolved.timeout)
            },
        );
        let avalanche_native_transport = legacy_rpc_transport(
            &resolved,
            endpoint_with_path(&resolved.avalanche_endpoint, "/ava"),
            &http,
            "avalanche.native",
        );
        let avalanche_index = avalanche_index_transports(&resolved, &http);
        let solana_ws = Arc::new(websocket_transport(
            &resolved,
            resolved.solana_rpc.as_ref(),
            &resolved.endpoint,
            "",
            "solana.subscriptions",
        )?);
        let ethereum_ws = Arc::new(websocket_transport(
            &resolved,
            resolved.ethereum_rpc.as_ref(),
            &resolved.endpoint,
            "/eth",
            "ethereum.subscriptions",
        )?);
        let avalanche_ws = Arc::new(websocket_transport(
            &resolved,
            resolved.avalanche_c_rpc.as_ref(),
            &resolved.avalanche_endpoint,
            "/ava-ws",
            "avalanche.subscriptions",
        )?);
        let base_ws = Arc::new(
            websocket_transport(
                &resolved,
                resolved.base_rpc.as_ref(),
                &resolved.base_endpoint,
                "",
                "base.subscriptions",
            )?
            .with_origin_endpoint(),
        );
        let (account_rest, user_rest) = if let Some(api_key) = &resolved.api_key {
            (
                RestTransport::new(
                    api_key.clone(),
                    resolved.account_endpoint.clone(),
                    resolved.headers.clone(),
                    resolved.timeout,
                    http.clone(),
                ),
                RestTransport::new(
                    api_key.clone(),
                    resolved.user_endpoint.clone(),
                    resolved.headers.clone(),
                    resolved.timeout,
                    http.clone(),
                ),
            )
        } else {
            (
                RestTransport::unavailable("account", resolved.timeout, http.clone()),
                RestTransport::unavailable("usage", resolved.timeout, http.clone()),
            )
        };
        let swap = SwapClient::new(
            Arc::clone(&ethereum_transport),
            Arc::clone(&avalanche_c_transport),
        );

        Ok(Self {
            account: AccountClient::new(account_rest),
            arbitrum: ArbitrumClient::new(arbitrum_transport),
            avalanche: AvalancheClient::new(
                &avalanche_c_transport,
                avalanche_native_transport,
                avalanche_ws,
                avalanche_index,
            ),
            bsc: BscClient::new(bsc_transport),
            arc: ArcClient::new(arc_transport),
            base: BaseClient::new(base_transport, base_ws),
            bitcoin: BitcoinClient::new(bitcoin_transport),
            ethereum: EthereumClient::new(ethereum_transport, ethereum_ws),
            kaia: KaiaClient::new(kaia_transport),
            hyperliquid: HyperliquidClient::new(hyperliquid_transport),
            monad: MonadClient::new(monad_transport),
            optimism: OptimismClient::new(optimism_transport),
            robinhood: RobinhoodClient::new(robinhood_transport),
            solana: SolanaClient::new(solana_transport, solana_ws),
            polygon: PolygonClient::new(polygon_transport),
            soneium: SoneiumClient::new(soneium_transport),
            swap,
            usage: UsageClient::new(user_rest),
            near: NearClient::new(near_transport),
            tron: TronClient::new(tron_transport, tron_http),
            sui: SuiClient::new(sui_transport),
        })
    }

    /// Builds a test client with a private deterministic swap clock.
    #[cfg(test)]
    pub(crate) fn new_with_swap_clock(
        config: ErpcClientConfig,
        clock: fn() -> u64,
    ) -> Result<Self> {
        let mut client = Self::new(config)?;
        client.swap = client.swap.with_clock(clock);
        Ok(client)
    }

    /// Closes all subscription connections. HTTP clients need no explicit close.
    pub async fn close(&self) {
        self.solana.subscriptions.close().await;
        self.ethereum.subscriptions.close().await;
        self.base.subscriptions().close().await;
        self.avalanche.subscriptions.close().await;
    }
}
