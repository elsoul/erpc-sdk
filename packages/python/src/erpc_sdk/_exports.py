"""Where `erpc_sdk` finds a name when it is first used. `_api.py` tells type checkers the same."""

from __future__ import annotations

from importlib import import_module

# The names that the package takes from each module. A public module is itself a name as well.
_NAMES: dict[str, tuple[str, ...]] = {
    "_bridge_capabilities_data": (
        "BRIDGE_CAPABILITIES_AS_OF_DATE", "BRIDGE_CAPABILITIES_CONTENT_DIGEST",
        "BRIDGE_CAPABILITIES_JSON",
    ),
    "_documented_rpc_methods": ("AVALANCHE_EXTRA_RPC_METHODS", "ETHEREUM_EXTRA_RPC_METHODS"),
    "_swap_execution_capabilities_data": (
        "SWAP_EXECUTION_CAPABILITIES_AS_OF_DATE", "SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST",
        "SWAP_EXECUTION_CAPABILITIES_JSON", "SWAP_EXECUTION_FUNCTION_SELECTOR",
        "SWAP_EXECUTION_FUNCTION_SIGNATURE",
    ),
    "arbitrum": ("ARBITRUM_RPC_METHODS", "ArbitrumClient", "ArbitrumRpcClient"),
    "arc": ("ARC_RPC_METHODS", "ArcClient", "ArcRpcClient"),
    "base": ("BASE_RPC_METHODS", "BaseClient", "BaseRpcClient"),
    "bitcoin": (
        "BITCOIN_RPC_METHODS", "BitcoinClient", "BitcoinPendingRequest", "BitcoinRpcClient",
    ),
    "bitcoin_codec": ("BitcoinJsonValue",),
    "bitcoin_transport": (),
    "bridge": (
        "BRIDGE_ERROR_MESSAGES", "BridgeClient", "BridgeError", "BridgeErrorCode",
        "BridgeRequestOptions", "MayanEvmUnsignedTransaction", "MayanSolanaUnsignedTransaction",
        "MayanSwiftV2BridgeClient", "MayanSwiftV2BridgeConfig", "MayanSwiftV2Build",
        "MayanSwiftV2BuildRequest", "MayanSwiftV2BuildResult", "MayanSwiftV2BuildUnsignedRequest",
        "MayanSwiftV2BuildValidation", "MayanSwiftV2LocalBuildConfig", "MayanSwiftV2Quote",
        "MayanSwiftV2QuoteRequest", "MayanSwiftV2QuoteResult", "MayanSwiftV2SourceSwap",
        "MayanSwiftV2Status", "MayanSwiftV2StatusRequest", "MayanSwiftV2StatusResult",
        "MayanSwiftV2UnsignedTransaction", "create_mayan_swift_v2_bridge_client",
    ),
    "bridge_local": (
        "MayanSwiftV2LocalBuild", "MayanSwiftV2LocalBuildRequest",
        "MayanSwiftV2LocalBuildValidation", "MayanSwiftV2LocalConstruction",
        "MayanSwiftV2LocalContext", "MayanSwiftV2LocalEvmRpcEvidence",
        "MayanSwiftV2LocalSolanaRpcEvidence", "MayanSwiftV2LocalSolanaRpcLookupTableEvidence",
        "MayanSwiftV2LocalSourceRpcEvidence", "MayanSwiftV2LocalSourceSwapEvmRouter",
        "MayanSwiftV2LocalSourceSwapInstruction", "MayanSwiftV2LocalSourceSwapInstructionAccount",
        "MayanSwiftV2LocalSourceSwapNone", "MayanSwiftV2LocalSourceSwapPlan",
        "MayanSwiftV2LocalSourceSwapSolanaJupiter", "MayanSwiftV2SourceSwapPlan",
    ),
    "bsc": ("BSC_RPC_METHODS", "BscClient", "BscRpcClient"),
    "client": (
        "AvalancheClient", "AvalancheIndexClient", "ErpcClient", "ErpcCloudClient",
        "EthereumClient", "SolanaClient", "create_erpc_client", "create_erpc_cloud_client",
    ),
    "config": (
        "DEFAULT_ACCOUNT_ENDPOINT", "DEFAULT_ARBITRUM_ENDPOINT", "DEFAULT_ARC_ENDPOINT",
        "DEFAULT_AVALANCHE_ENDPOINT", "DEFAULT_BASE_ENDPOINT", "DEFAULT_BSC_ENDPOINT",
        "DEFAULT_ENDPOINT", "DEFAULT_HYPERLIQUID_ENDPOINT", "DEFAULT_KAIA_ENDPOINT",
        "DEFAULT_MONAD_ENDPOINT", "DEFAULT_NEAR_ENDPOINT", "DEFAULT_OPTIMISM_ENDPOINT",
        "DEFAULT_POLYGON_ENDPOINT", "DEFAULT_ROBINHOOD_ENDPOINT", "DEFAULT_SONEIUM_ENDPOINT",
        "DEFAULT_SUI_ENDPOINT", "DEFAULT_TIMEOUT", "DEFAULT_TRON_ENDPOINT", "DEFAULT_USER_ENDPOINT",
        "ErpcClientConfig", "ErpcCloudClientConfig", "RpcEndpointConfig",
        "SuiGrpcWebEndpointConfig",
    ),
    "dex_catalog": (
        "DEXES", "DEX_ALIASES", "DEX_CATALOG_AS_OF_DATE", "DEX_CATALOG_CONTENT_DIGEST",
        "DEX_CATALOG_VERSION", "DEX_CHAIN_IDS", "DEX_DEPLOYMENTS", "NATIVE_WRAP_DEFINITIONS",
        "POOLS", "POOL_DEFINITIONS", "DexAlias", "DexChainId", "DexChainIds", "DexDeployment",
        "DexStatus", "NativeWrapDefinition", "PoolAdapter", "PoolDefinition", "dexes",
        "find_pool_definition_by_address", "find_pool_definitions_by_pair", "get_dex_deployment",
        "get_native_wrap_definition", "get_pool_definition", "list_pool_definitions", "pools",
    ),
    "errors": (
        "ErpcAbortedError", "ErpcBatchPolicyError", "ErpcConfigError", "ErpcError", "ErpcErrorCode",
        "ErpcHttpError", "ErpcInvalidResponseError", "ErpcJsonRpcError", "ErpcNotConfiguredError",
        "ErpcTimeoutError", "ErpcTransportError",
    ),
    "ethereum": ("AvalancheRpcNamespace", "EthereumRpcNamespace"),
    "hyperliquid": ("HYPERLIQUID_RPC_METHODS", "HyperliquidClient", "HyperliquidRpcClient"),
    "kaia": ("KAIA_RPC_METHODS", "KaiaClient", "KaiaRpcClient"),
    "monad": ("MONAD_RPC_METHODS", "MonadClient", "MonadRpcClient"),
    "near": (
        "NEAR_RPC_METHODS", "NearAccessKeyReference", "NearAccountView", "NearBlockHeader",
        "NearBlockId", "NearBlockReference", "NearBlockView", "NearChunkReference", "NearClient",
        "NearEpochReference", "NearFinality", "NearJsonValue", "NearNodeVersion",
        "NearPendingRequest", "NearRpcClient", "NearStatus", "NearSyncInfo",
        "NearTransactionReference", "NearWaitUntil",
    ),
    "near_references": (),
    "near_transport": (),
    "optimism": ("OPTIMISM_RPC_METHODS", "OptimismClient", "OptimismRpcClient"),
    "polygon": ("POLYGON_RPC_METHODS", "PolygonClient", "PolygonRpcClient"),
    "rest": (
        "AccountClient", "CloudCatalogClient", "CloudCreditClient", "CloudResourcesClient",
        "UsageClient",
    ),
    "robinhood": ("ROBINHOOD_RPC_METHODS", "RobinhoodClient", "RobinhoodRpcClient"),
    "rpc": (
        "AVALANCHE_AVAX_METHODS", "AVALANCHE_INDEX_METHODS", "AVALANCHE_INFO_METHODS",
        "AVALANCHE_PROPOSER_VM_METHODS", "AVALANCHE_P_CHAIN_METHODS", "AVALANCHE_X_CHAIN_METHODS",
        "ETHEREUM_RPC_METHODS", "ETHEREUM_SUBSCRIPTION_METHODS", "SOLANA_ANALYTICS_METHODS",
        "SOLANA_DAS_METHODS", "SOLANA_ENHANCED_SUBSCRIPTION_METHODS", "SOLANA_HISTORY_METHODS",
        "SOLANA_LEADER_METHODS", "SOLANA_RPC_METHODS", "PendingRpcBatchRequest",
        "PendingRpcRequest", "RpcNamespace",
    ),
    "soneium": ("SONEIUM_RPC_METHODS", "SoneiumClient", "SoneiumRpcClient"),
    "subscriptions": (
        "EthereumSubscriptions", "RpcSubscription", "SolanaSubscriptions",
        "WebSocketJsonRpcTransport",
    ),
    "sui": (
        "SUI_GRPC_WEB_CONTENT_TYPE", "SUI_GRPC_WEB_METHODS", "PendingSuiGrpcWebRequest",
        "SuiBalance", "SuiClient", "SuiGrpcWebClient", "SuiObjectSummary", "SuiServiceInfo",
    ),
    "swap": (
        "SWAP_EXECUTION_ERROR_MESSAGES", "SWAP_QUOTE_ERROR_MESSAGES", "EvmBlockSnapshot",
        "ExactInputQuoteRequest", "ExactInputQuoteResult", "ExactInputSwapAllowance",
        "ExactInputSwapPathEntry", "ExactInputSwapPreparation", "ExactInputSwapRequest",
        "ExactInputSwapSimulation", "ExactInputSwapTransaction", "PrepareExactInputSwapRequest",
        "PrepareExactInputSwapResult", "QuoteFee", "SimulateExactInputSwapResult", "SwapClient",
        "SwapExecutionError", "SwapExecutionErrorCode", "SwapFreshness", "SwapPreparation",
        "SwapQuoteError", "SwapQuoteErrorCode", "SwapSimulation",
    ),
    "token_catalog": (
        "TOKENS", "TOKEN_ALIASES", "TOKEN_ASSETS", "TOKEN_CATALOG_AS_OF_DATE",
        "TOKEN_CATALOG_CONTENT_DIGEST", "TOKEN_CATALOG_VERSION", "TOKEN_CHAIN_IDS",
        "TOKEN_DEPLOYMENTS", "TokenAlias", "TokenAsset", "TokenChainId", "TokenChainIds",
        "TokenDeployment", "TokenRepresentationKind", "TokenStableCurrency", "TokenStandard",
        "TokenStatus", "find_token_deployment_by_address", "find_token_deployments_by_symbol",
        "get_native_token_deployment", "get_token_asset", "get_token_deployment",
        "list_token_deployments", "tokens",
    ),
    "token_rankings": (
        "TOKEN_RANKINGS", "TOKEN_RANKINGS_AS_OF", "TOKEN_RANKINGS_BY_CHAIN",
        "TOKEN_RANKINGS_CONTENT_DIGEST", "TOKEN_RANKINGS_COVERAGE", "TOKEN_RANKINGS_METADATA",
        "TOKEN_RANKINGS_METRIC", "TOKEN_RANKINGS_SCHEMA_VERSION", "TOKEN_RANKINGS_SOURCE_IDS",
        "TOKEN_RANKINGS_STATUS", "TokenRanking", "TokenRankingCoverage", "TokenRankingMetadata",
        "TokenRankingMetric", "TokenRankingStatus", "list_token_rankings",
    ),
    "transport": ("HttpJsonRpcTransport",),
    "tron": (
        "TRON_RPC_METHODS", "TronClient", "TronJsonValue", "TronPendingRequest", "TronRpcClient",
        "TronWalletClient", "TronWalletSolidityClient",
    ),
    "tron_transport": (),
    "types": (
        "AssetBatchRequest", "AssetListRequest", "AssetRequest", "CloudCredit", "CloudOffering",
        "CloudResource", "CloudResourceKind", "CloudResourceMode", "CloudResourceStatus",
        "DEFAULT_REQUEST_OPTIONS", "JsonPrimitive", "JsonRpcId", "JsonRpcParams", "JsonValue",
        "MonthlyApiKeyChainUsage", "MonthlyApiKeyMethodUsage", "MonthlyApiKeyUsage",
        "MonthlyApiKeyUsageEntry", "PriorityFeeEstimate", "RequestOptions", "RpcBatchCall",
        "SolanaContext", "SolanaContextResult", "TokenBalance",
        # `types.py` only imports these. The package has always had them too.
        "Literal", "NotRequired", "TypeAlias", "TypedDict", "annotations", "asyncio", "dataclass",
    ),
}

HOMES = {name: module for module, names in _NAMES.items() for name in names}
HOMES |= {module: module for module in _NAMES if not module.startswith("_")}


def find(name: str) -> object:
    """Load the module of a name, and return what the name stands for.

    The package keeps nothing. A test may have replaced the value for a moment only.
    """
    home = HOMES.get(name)
    if home is None:
        raise AttributeError(f"module {__package__!r} has no attribute {name!r}")
    module = import_module(f".{home}", __package__)
    return module if home == name else getattr(module, name)


def _for_bundlers() -> None:
    """Never called: a tool that packs a program into one file follows import statements only."""
    from . import _api  # noqa: F401
