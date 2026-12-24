// Package erpc provides a context-aware Go client for ERPC JSON-RPC, REST,
// and WebSocket subscriptions.
package erpc

import (
	"context"
	"encoding/json"
	"net/url"
)

// Client groups all API namespaces backed by one API key and optional direct
// chain RPC endpoints.
type Client struct {
	Solana      *SolanaClient
	Ethereum    *EthereumClient
	Avalanche   *AvalancheClient
	Bitcoin     *BitcoinClient
	Base        *BaseClient
	Arbitrum    *ArbitrumClient
	Polygon     *PolygonClient
	Bsc         *BscClient
	Optimism    *OptimismClient
	Kaia        *KaiaClient
	Soneium     *SoneiumClient
	Monad       *MonadClient
	Hyperliquid *HyperliquidClient
	Arc         *ArcClient
	Robinhood   *RobinhoodClient
	Near        *NearClient
	Tron        *TronClient
	Sui         *SuiClient
	Swap        *SwapClient
	Account     *AccountClient
	Usage       *UsageClient
}

// NewClient validates config and creates an inert client. It performs no
// network I/O until a method is called.
func NewClient(config Config) (*Client, error) {
	resolved, err := resolveConfig(config)
	if err != nil {
		return nil, err
	}
	solanaHTTP := rpcHTTPTransport(resolved, resolved.solanaRPC, resolved.endpoint, "solana.rpc")
	ethereumHTTP := rpcHTTPTransport(resolved, resolved.ethereumRPC, endpointPath(resolved.endpoint, "/eth"), "ethereum.rpc")
	avalancheHTTP := rpcHTTPTransport(resolved, resolved.avalancheCRPC, endpointPath(resolved.avalancheEndpoint, "/ava"), "avalanche.rpc")
	if resolved.avalancheCRPC == nil {
		avalancheHTTP.evmPath = "/ext/bc/C/rpc"
	}
	avalancheNativeHTTP := legacyOrUnavailableHTTPTransport(resolved, endpointPath(resolved.avalancheEndpoint, "/ava"), "avalanche.avax")
	avalancheIndex := &AvalancheIndexClient{
		CChainBlocks: newAvalancheRPCNamespace(
			legacyOrUnavailableHTTPTransport(resolved, endpointPath(resolved.avalancheEndpoint, "/ava/ext/index/C/block"), "avalanche.index.cChainBlocks"),
			"index",
			AvalancheIndexMethods,
		),
		PChainBlocks: newAvalancheRPCNamespace(
			legacyOrUnavailableHTTPTransport(resolved, endpointPath(resolved.avalancheEndpoint, "/ava/ext/index/P/block"), "avalanche.index.pChainBlocks"),
			"index",
			AvalancheIndexMethods,
		),
		XChainBlocks: newAvalancheRPCNamespace(
			legacyOrUnavailableHTTPTransport(resolved, endpointPath(resolved.avalancheEndpoint, "/ava/ext/index/X/block"), "avalanche.index.xChainBlocks"),
			"index",
			AvalancheIndexMethods,
		),
		XChainTransactions: newAvalancheRPCNamespace(
			legacyOrUnavailableHTTPTransport(resolved, endpointPath(resolved.avalancheEndpoint, "/ava/ext/index/X/tx"), "avalanche.index.xChainTransactions"),
			"index",
			AvalancheIndexMethods,
		),
	}
	solanaWS := rpcWebSocketTransport(resolved, resolved.solanaRPC, websocketURL(resolved.endpoint, resolved.apiKey, ""), "solana.subscriptions")
	ethereumWS := rpcWebSocketTransport(resolved, resolved.ethereumRPC, websocketURL(resolved.endpoint, resolved.apiKey, "/eth"), "ethereum.subscriptions")
	avalancheWS := rpcWebSocketTransport(resolved, resolved.avalancheCRPC, websocketURL(resolved.avalancheEndpoint, resolved.apiKey, "/ava-ws"), "avalanche.subscriptions")
	accountREST := legacyOrUnavailableRESTTransport(resolved, resolved.accountEndpoint, "account")
	userREST := legacyOrUnavailableRESTTransport(resolved, resolved.userEndpoint, "usage")
	bitcoinTransport := newC1BitcoinTransport(
		resolved,
		endpointPath(resolved.endpoint, "bitcoin"),
		resolved.bitcoinRPC,
		bitcoinReadFacts,
	)
	documentedHTTP := func(endpoint *url.URL, direct *resolvedRPCEndpointConfig, namespace string) *c1HTTPTransport {
		return newC1EVMTransport(resolved, endpoint, direct, c1MethodFacts{}, namespace)
	}
	baseWS := rpcWebSocketTransport(resolved, resolved.baseRPC, websocketURL(resolved.baseEndpoint, resolved.apiKey, ""), "base.subscriptions")
	baseWS.hidePath(resolved.baseRPC)
	nearTransport := newC1EVMTransport(resolved, resolved.nearEndpoint, resolved.nearRPC, nearReadFacts, "near.rpc")
	tronHTTPEndpoint := resolved.tronEndpoint
	if resolved.tronRPC != nil {
		// A caller with an own node never falls back to the hosted HTTP API.
		tronHTTPEndpoint = nil
	}
	suiTransport := newSuiGRPCWebTransport(resolved, resolved.suiEndpoint, resolved.suiGRPCWeb)
	solana := newSolanaClient(solanaHTTP, solanaWS)
	if resolved.solanaRPC == nil && resolved.apiKey == "" {
		solana.DAS = &RPCNamespace{transport: newUnavailableHTTPRPCTransport(resolved, "solana.das"), policy: batchAny}
		solana.History = &RPCNamespace{transport: newUnavailableHTTPRPCTransport(resolved, "solana.history"), policy: batchAny}
		solana.Leaders = &RPCNamespace{transport: newUnavailableHTTPRPCTransport(resolved, "solana.leaders"), policy: batchUnsupported}
		solana.Analytics = &RPCNamespace{transport: newUnavailableHTTPRPCTransport(resolved, "solana.analytics"), policy: batchAny}
	}
	avalanche := newAvalancheClient(avalancheHTTP, avalancheWS, avalancheIndex, avalancheNativeHTTP)
	if resolved.avalancheCRPC == nil && resolved.apiKey == "" {
		avalanche.AVAX = newUnavailableAvalancheNamespace(resolved, "avalanche.avax", "avax", AvalancheAVAXMethods)
		avalanche.XChain = newUnavailableAvalancheNamespace(resolved, "avalanche.xChain", "avm", AvalancheXChainMethods)
		avalanche.PChain = newUnavailableAvalancheNamespace(resolved, "avalanche.pChain", "platform", AvalanchePChainMethods)
		avalanche.ProposerVM = newUnavailableAvalancheNamespace(resolved, "avalanche.proposerVM", "proposervm", AvalancheProposerVMMethods)
		avalanche.Info = newUnavailableAvalancheNamespace(resolved, "avalanche.info", "info", AvalancheInfoMethods)
	}
	return &Client{
		Solana:      solana,
		Ethereum:    newEthereumClient(ethereumHTTP, ethereumWS),
		Avalanche:   avalanche,
		Bitcoin:     newBitcoinClient(bitcoinTransport, c1BitcoinFacts(bitcoinReadFacts)),
		Base:        newBaseClient(documentedHTTP(resolved.baseEndpoint, resolved.baseRPC, "base.rpc"), baseWS),
		Arbitrum:    newArbitrumClient(documentedHTTP(resolved.arbitrumEndpoint, resolved.arbitrumRPC, "arbitrum.rpc")),
		Polygon:     newPolygonClient(documentedHTTP(resolved.polygonEndpoint, resolved.polygonRPC, "polygon.rpc")),
		Bsc:         newBscClient(documentedHTTP(resolved.bscEndpoint, resolved.bscRPC, "bsc.rpc")),
		Optimism:    newOptimismClient(documentedHTTP(resolved.optimismEndpoint, resolved.optimismRPC, "optimism.rpc")),
		Kaia:        newKaiaClient(documentedHTTP(resolved.kaiaEndpoint, resolved.kaiaRPC, "kaia.rpc")),
		Soneium:     newSoneiumClient(documentedHTTP(resolved.soneiumEndpoint, resolved.soneiumRPC, "soneium.rpc")),
		Monad:       newMonadClient(documentedHTTP(resolved.monadEndpoint, resolved.monadRPC, "monad.rpc")),
		Hyperliquid: newHyperliquidClient(documentedHTTP(resolved.hyperliquidEndpoint, resolved.hyperliquidRPC, "hyperliquid.rpc")),
		Arc:         newArcClient(documentedHTTP(resolved.arcEndpoint, resolved.arcRPC, "arc.rpc")),
		Robinhood:   newRobinhoodClient(documentedHTTP(resolved.robinhoodEndpoint, resolved.robinhoodRPC, "robinhood.rpc")),
		Near:        newNearClient(nearTransport, c1NearFacts(nearReadFacts)),
		Tron: newTronClient(
			documentedHTTP(resolved.tronEndpoint, resolved.tronRPC, "tron.rpc"),
			documentedHTTP(tronHTTPEndpoint, resolved.tronHTTP, "tron.wallet"),
		),
		Sui:     newSuiClient(suiTransport),
		Swap:    newSwapClient(ethereumHTTP, avalancheHTTP),
		Account: &AccountClient{transport: accountREST},
		Usage:   &UsageClient{transport: userREST},
	}, nil
}

func rpcHTTPTransport(
	config resolvedConfig,
	override *resolvedRPCEndpointConfig,
	legacyEndpoint *url.URL,
	namespace string,
) *httpRPCTransport {
	if override != nil {
		return newDirectHTTPRPCTransport(config, override)
	}
	return legacyOrUnavailableHTTPTransport(config, legacyEndpoint, namespace)
}

func legacyOrUnavailableHTTPTransport(config resolvedConfig, endpoint *url.URL, namespace string) *httpRPCTransport {
	if config.apiKey == "" {
		return newUnavailableHTTPRPCTransport(config, namespace)
	}
	return newHTTPRPCTransport(config, endpoint)
}

func rpcWebSocketTransport(
	config resolvedConfig,
	override *resolvedRPCEndpointConfig,
	legacyEndpoint *url.URL,
	namespace string,
) *webSocketTransport {
	if override != nil {
		return newDirectWebSocketTransport(override, config.timeout, namespace)
	}
	if config.apiKey == "" {
		return newUnavailableWebSocketTransport(config.timeout, namespace)
	}
	return newWebSocketTransport(legacyEndpoint, config)
}

func legacyOrUnavailableRESTTransport(config resolvedConfig, endpoint *url.URL, namespace string) *restTransport {
	if config.apiKey == "" {
		return newUnavailableRESTTransport(namespace, config)
	}
	return newRESTTransport(config.apiKey, endpoint, config)
}

// Close closes subscription connections, and ends the calls that wait for one. HTTP requests
// require no close, and still work after it. A new subscription opens a new connection, which
// needs another Close.
func (c *Client) Close() error {
	first := c.Solana.Subscriptions.close()
	if err := c.Ethereum.Subscriptions.close(); first == nil {
		first = err
	}
	if err := c.Base.Subscriptions.close(); first == nil {
		first = err
	}
	if err := c.Avalanche.Subscriptions.close(); first == nil {
		first = err
	}
	return first
}

// SolanaClient groups standard and extended Solana APIs.
type SolanaClient struct {
	RPC           *SolanaRPCClient
	DAS           *RPCNamespace
	History       *RPCNamespace
	Leaders       *RPCNamespace
	Analytics     *RPCNamespace
	Subscriptions *SolanaSubscriptions
}

func newSolanaClient(transport *httpRPCTransport, ws *webSocketTransport) *SolanaClient {
	return &SolanaClient{
		RPC:           &SolanaRPCClient{RPCNamespace: &RPCNamespace{transport: transport, policy: batchSolanaStandard}},
		DAS:           &RPCNamespace{transport: transport, policy: batchAny},
		History:       &RPCNamespace{transport: transport, policy: batchAny},
		Leaders:       &RPCNamespace{transport: transport, policy: batchUnsupported},
		Analytics:     &RPCNamespace{transport: transport, policy: batchAny},
		Subscriptions: &SolanaSubscriptions{transport: ws},
	}
}

// SolanaRPCClient provides standard Solana JSON-RPC with a typed method for every
// name in SolanaRPCMethods.
type SolanaRPCClient struct{ *RPCNamespace }

// GetSlot calls getSlot.
// Parameters, in order: config.
func (c *SolanaRPCClient) GetSlot(ctx context.Context, params ...any) (uint64, error) {
	return NewRequest[uint64](c.RPCNamespace, "getSlot", positional(params)).Send(ctx)
}

// GetBalance calls getBalance.
// Options, in order: config.
func (c *SolanaRPCClient) GetBalance(ctx context.Context, address string, options ...any) (SolanaContextResult[uint64], error) {
	return NewRequest[SolanaContextResult[uint64]](c.RPCNamespace, "getBalance", append([]any{address}, options...)).Send(ctx)
}

// GetAccountInfo calls getAccountInfo.
// Options, in order: config.
func (c *SolanaRPCClient) GetAccountInfo(ctx context.Context, address string, options ...any) (SolanaContextResult[json.RawMessage], error) {
	return NewRequest[SolanaContextResult[json.RawMessage]](c.RPCNamespace, "getAccountInfo", append([]any{address}, options...)).Send(ctx)
}

// GetLatestBlockhash calls getLatestBlockhash.
// Options, in order: config.
func (c *SolanaRPCClient) GetLatestBlockhash(ctx context.Context, options ...any) (json.RawMessage, error) {
	return NewRequest[json.RawMessage](c.RPCNamespace, "getLatestBlockhash", positional(options)).Send(ctx)
}

// GetTransaction calls getTransaction.
// Options, in order: config.
func (c *SolanaRPCClient) GetTransaction(ctx context.Context, signature string, options ...any) (json.RawMessage, error) {
	return NewRequest[json.RawMessage](c.RPCNamespace, "getTransaction", append([]any{signature}, options...)).Send(ctx)
}

// SendTransaction is attempted exactly once. The SDK never retries a
// state-changing request automatically.
func (c *SolanaRPCClient) SendTransaction(ctx context.Context, transaction string, options ...any) (string, error) {
	return NewRequest[string](c.RPCNamespace, "sendTransaction", append([]any{transaction}, options...)).Send(ctx)
}

// SimulateTransaction calls simulateTransaction.
// Options, in order: config.
func (c *SolanaRPCClient) SimulateTransaction(ctx context.Context, transaction string, options ...any) (json.RawMessage, error) {
	return NewRequest[json.RawMessage](c.RPCNamespace, "simulateTransaction", append([]any{transaction}, options...)).Send(ctx)
}

// SolanaContext is standard response context metadata.
type SolanaContext struct {
	APIVersion string `json:"apiVersion,omitempty"`
	Slot       uint64 `json:"slot"`
}

// SolanaContextResult wraps a value with standard response context metadata.
type SolanaContextResult[T any] struct {
	Context SolanaContext `json:"context"`
	Value   T             `json:"value"`
}

// EthereumClient groups standard RPC and subscriptions.
type EthereumClient struct {
	RPC           *EthereumRPCClient
	Subscriptions *EthereumSubscriptions
}

func newEthereumClient(transport *httpRPCTransport, ws *webSocketTransport) *EthereumClient {
	return &EthereumClient{
		RPC:           newEthereumRPCClient(transport),
		Subscriptions: &EthereumSubscriptions{transport: ws},
	}
}

// EthereumRPCClient provides Ethereum JSON-RPC with a typed method for every
// documented call. Avalanche has the same client; it offers the calls of
// EthereumRPCMethods and AvalancheExtraRPCMethods. ChainID and EthChainID send the
// same request, and so do the five other pairs of names. The clients of the other
// EVM chains have only the name with Eth.
type EthereumRPCClient struct {
	*RPCNamespace
	evmCoreRPC
	evmClientVersionRPC
	evmHashRPC
	evmAccountRPC
	evmProofRPC
	evmExtendedRPC
	evmEthereumRPC
	evmPeerRPC
	evmTxpoolRPC
	evmTxpoolContentRPC
	evmBlockTraceRPC
	evmDebugBundleRPC
	evmDebugNodeRPC
	evmDebugTraceRPC
	evmTraceRPC
}

func newEthereumRPCClient(transport rpcTransport) *EthereumRPCClient {
	namespace := &RPCNamespace{transport: transport, policy: batchAny}
	return &EthereumRPCClient{
		RPCNamespace:        namespace,
		evmCoreRPC:          evmCoreRPC{namespace},
		evmClientVersionRPC: evmClientVersionRPC{namespace},
		evmHashRPC:          evmHashRPC{namespace},
		evmAccountRPC:       evmAccountRPC{namespace},
		evmProofRPC:         evmProofRPC{namespace},
		evmExtendedRPC:      evmExtendedRPC{namespace},
		evmEthereumRPC:      evmEthereumRPC{namespace},
		evmPeerRPC:          evmPeerRPC{namespace},
		evmTxpoolRPC:        evmTxpoolRPC{namespace},
		evmTxpoolContentRPC: evmTxpoolContentRPC{namespace},
		evmBlockTraceRPC:    evmBlockTraceRPC{namespace},
		evmDebugBundleRPC:   evmDebugBundleRPC{namespace},
		evmDebugNodeRPC:     evmDebugNodeRPC{namespace},
		evmDebugTraceRPC:    evmDebugTraceRPC{namespace},
		evmTraceRPC:         evmTraceRPC{namespace},
	}
}

// ChainID calls eth_chainId.
func (c *EthereumRPCClient) ChainID(ctx context.Context) (string, error) {
	return NewRequest[string](c.RPCNamespace, "eth_chainId", []any{}).Send(ctx)
}

// BlockNumber calls eth_blockNumber.
func (c *EthereumRPCClient) BlockNumber(ctx context.Context) (string, error) {
	return NewRequest[string](c.RPCNamespace, "eth_blockNumber", []any{}).Send(ctx)
}

// GetBalance calls eth_getBalance.
func (c *EthereumRPCClient) GetBalance(ctx context.Context, address, block string) (string, error) {
	return NewRequest[string](c.RPCNamespace, "eth_getBalance", []any{address, block}).Send(ctx)
}

// GetBlockByNumber calls eth_getBlockByNumber.
func (c *EthereumRPCClient) GetBlockByNumber(ctx context.Context, block string, fullTransactions bool) (json.RawMessage, error) {
	return NewRequest[json.RawMessage](c.RPCNamespace, "eth_getBlockByNumber", []any{block, fullTransactions}).Send(ctx)
}

// Call calls eth_call.
func (c *EthereumRPCClient) Call(ctx context.Context, transaction any, block string) (string, error) {
	return NewRequest[string](c.RPCNamespace, "eth_call", []any{transaction, block}).Send(ctx)
}

// SendRawTransaction is attempted exactly once. The SDK never retries it.
func (c *EthereumRPCClient) SendRawTransaction(ctx context.Context, transaction string) (string, error) {
	return NewRequest[string](c.RPCNamespace, "eth_sendRawTransaction", []any{transaction}).Send(ctx)
}

func positional(values []any) []any {
	if values == nil {
		return []any{}
	}
	return values
}
