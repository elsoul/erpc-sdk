package erpc

// Defaults, the configuration of a client, and how it is resolved. The settings
// of one endpoint are in config_endpoints.go.

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	DefaultEndpoint          = "https://edge.erpc.global"
	DefaultAvalancheEndpoint = "https://ava-rpc.erpc.global"
	DefaultAccountEndpoint   = "https://solana-rpc.erpc.global"
	DefaultUserEndpoint      = "https://user-api.erpc.global"
	DefaultTimeout           = 30 * time.Second
)

// Config configures Client. APIKey is retained in memory but never returned by
// Endpoint methods or SDK errors.
type Config struct {
	APIKey              string
	Endpoint            string
	AvalancheEndpoint   string
	BaseEndpoint        string
	ArbitrumEndpoint    string
	PolygonEndpoint     string
	BscEndpoint         string
	OptimismEndpoint    string
	KaiaEndpoint        string
	SoneiumEndpoint     string
	MonadEndpoint       string
	HyperliquidEndpoint string
	ArcEndpoint         string
	RobinhoodEndpoint   string
	NearEndpoint        string
	TronEndpoint        string
	SuiEndpoint         string
	AccountEndpoint     string
	UserEndpoint        string
	Headers             http.Header
	Timeout             time.Duration
	HTTPClient          *http.Client
	SolanaRPC           *RPCEndpointConfig
	EthereumRPC         *RPCEndpointConfig
	AvalancheCRPC       *RPCEndpointConfig
	BitcoinRPC          *RPCEndpointConfig
	BaseRPC             *RPCEndpointConfig
	ArbitrumRPC         *RPCEndpointConfig
	PolygonRPC          *RPCEndpointConfig
	BscRPC              *RPCEndpointConfig
	OptimismRPC         *RPCEndpointConfig
	KaiaRPC             *RPCEndpointConfig
	SoneiumRPC          *RPCEndpointConfig
	MonadRPC            *RPCEndpointConfig
	HyperliquidRPC      *RPCEndpointConfig
	ArcRPC              *RPCEndpointConfig
	RobinhoodRPC        *RPCEndpointConfig
	NearRPC             *RPCEndpointConfig
	TronRPC             *RPCEndpointConfig
	// TronHTTP is the base URL of a TRON node's HTTP API, for Tron.Wallet and
	// Tron.WalletSolidity. The SDK appends the wallet path to its path.
	TronHTTP   *RPCEndpointConfig
	SuiGRPCWeb *SuiGRPCWebEndpointConfig
}

type resolvedConfig struct {
	apiKey              string
	endpoint            *url.URL
	avalancheEndpoint   *url.URL
	baseEndpoint        *url.URL
	arbitrumEndpoint    *url.URL
	polygonEndpoint     *url.URL
	bscEndpoint         *url.URL
	optimismEndpoint    *url.URL
	kaiaEndpoint        *url.URL
	soneiumEndpoint     *url.URL
	monadEndpoint       *url.URL
	hyperliquidEndpoint *url.URL
	arcEndpoint         *url.URL
	robinhoodEndpoint   *url.URL
	nearEndpoint        *url.URL
	tronEndpoint        *url.URL
	suiEndpoint         *url.URL
	accountEndpoint     *url.URL
	userEndpoint        *url.URL
	headers             http.Header
	timeout             time.Duration
	httpClient          *http.Client
	solanaRPC           *resolvedRPCEndpointConfig
	ethereumRPC         *resolvedRPCEndpointConfig
	avalancheCRPC       *resolvedRPCEndpointConfig
	bitcoinRPC          *resolvedRPCEndpointConfig
	baseRPC             *resolvedRPCEndpointConfig
	arbitrumRPC         *resolvedRPCEndpointConfig
	polygonRPC          *resolvedRPCEndpointConfig
	bscRPC              *resolvedRPCEndpointConfig
	optimismRPC         *resolvedRPCEndpointConfig
	kaiaRPC             *resolvedRPCEndpointConfig
	soneiumRPC          *resolvedRPCEndpointConfig
	monadRPC            *resolvedRPCEndpointConfig
	hyperliquidRPC      *resolvedRPCEndpointConfig
	arcRPC              *resolvedRPCEndpointConfig
	robinhoodRPC        *resolvedRPCEndpointConfig
	nearRPC             *resolvedRPCEndpointConfig
	tronRPC             *resolvedRPCEndpointConfig
	tronHTTP            *resolvedRPCEndpointConfig
	suiGRPCWeb          *resolvedSuiGRPCWebEndpoint
}

func resolveConfig(config Config) (resolvedConfig, error) {
	key := strings.TrimSpace(config.APIKey)
	solanaRPC, err := resolveRPCEndpoint(config.SolanaRPC, "SolanaRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	ethereumRPC, err := resolveRPCEndpoint(config.EthereumRPC, "EthereumRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	avalancheCRPC, err := resolveRPCEndpoint(config.AvalancheCRPC, "AvalancheCRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	bitcoinRPC, err := resolveSealedRPCEndpoint(config.BitcoinRPC, "BitcoinRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	baseRPC, err := resolveRPCEndpoint(config.BaseRPC, "BaseRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	arbitrumRPC, err := resolveSealedRPCEndpoint(config.ArbitrumRPC, "ArbitrumRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	polygonRPC, err := resolveSealedRPCEndpoint(config.PolygonRPC, "PolygonRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	bscRPC, err := resolveSealedRPCEndpoint(config.BscRPC, "BscRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	optimismRPC, err := resolveSealedRPCEndpoint(config.OptimismRPC, "OptimismRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	kaiaRPC, err := resolveSealedRPCEndpoint(config.KaiaRPC, "KaiaRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	soneiumRPC, err := resolveSealedRPCEndpoint(config.SoneiumRPC, "SoneiumRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	monadRPC, err := resolveSealedRPCEndpoint(config.MonadRPC, "MonadRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	hyperliquidRPC, err := resolveSealedRPCEndpoint(config.HyperliquidRPC, "HyperliquidRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	arcRPC, err := resolveSealedRPCEndpoint(config.ArcRPC, "ArcRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	robinhoodRPC, err := resolveSealedRPCEndpoint(config.RobinhoodRPC, "RobinhoodRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	nearRPC, err := resolveSealedRPCEndpoint(config.NearRPC, "NearRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	tronRPC, err := resolveSealedRPCEndpoint(config.TronRPC, "TronRPC")
	if err != nil {
		return resolvedConfig{}, err
	}
	tronHTTP, err := resolveSealedRPCEndpoint(config.TronHTTP, "TronHTTP")
	if err != nil {
		return resolvedConfig{}, err
	}
	suiGRPCWeb, err := resolveSuiGRPCWebEndpoint(config.SuiGRPCWeb, "SuiGRPCWeb")
	if err != nil {
		return resolvedConfig{}, err
	}
	if key == "" && solanaRPC == nil && ethereumRPC == nil && avalancheCRPC == nil && bitcoinRPC == nil && baseRPC == nil && arbitrumRPC == nil && polygonRPC == nil && bscRPC == nil && optimismRPC == nil && kaiaRPC == nil && soneiumRPC == nil && monadRPC == nil && hyperliquidRPC == nil && arcRPC == nil && robinhoodRPC == nil && nearRPC == nil && tronRPC == nil && tronHTTP == nil && suiGRPCWeb == nil {
		return resolvedConfig{}, sdkError(ErrorConfig, "api_key must not be empty")
	}
	timeout := config.Timeout
	if timeout == 0 {
		timeout = DefaultTimeout
	}
	if timeout < 0 {
		return resolvedConfig{}, sdkError(ErrorConfig, "timeout must be positive")
	}
	endpoint, err := parseEndpoint(defaultString(config.Endpoint, DefaultEndpoint), false)
	if err != nil {
		return resolvedConfig{}, err
	}
	avalanche, err := parseEndpoint(defaultString(config.AvalancheEndpoint, DefaultAvalancheEndpoint), false)
	if err != nil {
		return resolvedConfig{}, err
	}
	base, err := parseC1HostedEndpoint(defaultString(config.BaseEndpoint, DefaultBaseEndpoint), "BaseEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	arbitrum, err := parseC1HostedEndpoint(defaultString(config.ArbitrumEndpoint, DefaultArbitrumEndpoint), "ArbitrumEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	polygon, err := parseGeneratedHostedEndpoint(config.PolygonEndpoint, "client-polygon-rpc", "PolygonEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	bsc, err := parseGeneratedHostedEndpoint(config.BscEndpoint, "client-bsc-rpc", "BscEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	optimism, err := parseGeneratedHostedEndpoint(config.OptimismEndpoint, "client-optimism-rpc", "OptimismEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	kaia, err := parseGeneratedHostedEndpoint(config.KaiaEndpoint, "client-kaia-rpc", "KaiaEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	soneium, err := parseGeneratedHostedEndpoint(config.SoneiumEndpoint, "client-soneium-rpc", "SoneiumEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	monad, err := parseGeneratedHostedEndpoint(config.MonadEndpoint, "client-monad-rpc", "MonadEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	hyperliquid, err := parseGeneratedHostedEndpoint(config.HyperliquidEndpoint, "client-hyperliquid-rpc", "HyperliquidEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	arc, err := parseGeneratedHostedEndpoint(config.ArcEndpoint, "client-arc-rpc", "ArcEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	robinhood, err := parseGeneratedHostedEndpoint(config.RobinhoodEndpoint, "client-robinhood-rpc", "RobinhoodEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	near, err := parseGeneratedHostedEndpoint(config.NearEndpoint, "client-near-rpc", "NearEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	tron, err := parseGeneratedHostedEndpoint(config.TronEndpoint, "client-tron-rpc", "TronEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	sui, err := parseGeneratedHostedEndpoint(config.SuiEndpoint, "client-sui-grpc", "SuiEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	account, err := parseEndpoint(defaultString(config.AccountEndpoint, DefaultAccountEndpoint), false)
	if err != nil {
		return resolvedConfig{}, err
	}
	user, err := parseEndpoint(defaultString(config.UserEndpoint, DefaultUserEndpoint), false)
	if err != nil {
		return resolvedConfig{}, err
	}
	httpClient := withoutRedirects(config.HTTPClient)
	headers := config.Headers.Clone()
	if headers == nil {
		headers = make(http.Header)
	}
	return resolvedConfig{
		apiKey: key, endpoint: endpoint, accountEndpoint: account,
		userEndpoint: user, headers: headers, timeout: timeout,
		httpClient: httpClient, avalancheEndpoint: avalanche,
		baseEndpoint: base, arbitrumEndpoint: arbitrum,
		polygonEndpoint: polygon, bscEndpoint: bsc, optimismEndpoint: optimism,
		kaiaEndpoint: kaia, soneiumEndpoint: soneium, monadEndpoint: monad,
		hyperliquidEndpoint: hyperliquid, arcEndpoint: arc, robinhoodEndpoint: robinhood,
		nearEndpoint: near, tronEndpoint: tron, suiEndpoint: sui,
		solanaRPC: solanaRPC, ethereumRPC: ethereumRPC, avalancheCRPC: avalancheCRPC,
		bitcoinRPC: bitcoinRPC, baseRPC: baseRPC, arbitrumRPC: arbitrumRPC,
		polygonRPC: polygonRPC, bscRPC: bscRPC, optimismRPC: optimismRPC,
		kaiaRPC: kaiaRPC, soneiumRPC: soneiumRPC, monadRPC: monadRPC,
		hyperliquidRPC: hyperliquidRPC, arcRPC: arcRPC, robinhoodRPC: robinhoodRPC,
		nearRPC: nearRPC, tronRPC: tronRPC, tronHTTP: tronHTTP, suiGRPCWeb: suiGRPCWeb,
	}, nil
}

func (config Config) String() string {
	apiKey := ""
	if strings.TrimSpace(config.APIKey) != "" {
		apiKey = "[REDACTED]"
	}
	baseEndpoint := config.BaseEndpoint
	if baseEndpoint == "" {
		baseEndpoint = DefaultBaseEndpoint
	}
	arbitrumEndpoint := config.ArbitrumEndpoint
	if arbitrumEndpoint == "" {
		arbitrumEndpoint = DefaultArbitrumEndpoint
	}
	return fmt.Sprintf("Config{APIKey:%q, Endpoint:%q, AvalancheEndpoint:%q, BaseEndpoint:%q, ArbitrumEndpoint:%q, PolygonEndpoint:%q, BscEndpoint:%q, OptimismEndpoint:%q, KaiaEndpoint:%q, SoneiumEndpoint:%q, MonadEndpoint:%q, HyperliquidEndpoint:%q, ArcEndpoint:%q, RobinhoodEndpoint:%q, NearEndpoint:%q, TronEndpoint:%q, SuiEndpoint:%q, AccountEndpoint:%q, UserEndpoint:%q, HeaderNames:%q, Timeout:%s, SolanaRPC:%v, EthereumRPC:%v, AvalancheCRPC:%v, BitcoinRPC:%s, BaseRPC:%s, ArbitrumRPC:%s, PolygonRPC:%s, BscRPC:%s, OptimismRPC:%s, KaiaRPC:%s, SoneiumRPC:%s, MonadRPC:%s, HyperliquidRPC:%s, ArcRPC:%s, RobinhoodRPC:%s, NearRPC:%s, TronRPC:%s, TronHTTP:%s, SuiGRPCWeb:%s}",
		apiKey, publicOriginEndpoint(config.Endpoint), publicOriginEndpoint(config.AvalancheEndpoint),
		publicOriginEndpoint(baseEndpoint), publicOriginEndpoint(arbitrumEndpoint),
		c1ConfigOrigin(config.PolygonEndpoint, "client-polygon-rpc"), c1ConfigOrigin(config.BscEndpoint, "client-bsc-rpc"),
		c1ConfigOrigin(config.OptimismEndpoint, "client-optimism-rpc"), c1ConfigOrigin(config.KaiaEndpoint, "client-kaia-rpc"),
		c1ConfigOrigin(config.SoneiumEndpoint, "client-soneium-rpc"), c1ConfigOrigin(config.MonadEndpoint, "client-monad-rpc"),
		c1ConfigOrigin(config.HyperliquidEndpoint, "client-hyperliquid-rpc"), c1ConfigOrigin(config.ArcEndpoint, "client-arc-rpc"),
		c1ConfigOrigin(config.RobinhoodEndpoint, "client-robinhood-rpc"), c1ConfigOrigin(config.NearEndpoint, "client-near-rpc"),
		c1ConfigOrigin(config.TronEndpoint, "client-tron-rpc"), c1ConfigOrigin(config.SuiEndpoint, "client-sui-grpc"),
		publicOriginEndpoint(config.AccountEndpoint), publicOriginEndpoint(config.UserEndpoint),
		headerNames(config.Headers), config.Timeout, config.SolanaRPC, config.EthereumRPC, config.AvalancheCRPC,
		c1RPCEndpointString(config.BitcoinRPC), c1RPCEndpointString(config.BaseRPC), c1RPCEndpointString(config.ArbitrumRPC),
		c1RPCEndpointString(config.PolygonRPC), c1RPCEndpointString(config.BscRPC), c1RPCEndpointString(config.OptimismRPC),
		c1RPCEndpointString(config.KaiaRPC), c1RPCEndpointString(config.SoneiumRPC), c1RPCEndpointString(config.MonadRPC),
		c1RPCEndpointString(config.HyperliquidRPC), c1RPCEndpointString(config.ArcRPC), c1RPCEndpointString(config.RobinhoodRPC),
		c1RPCEndpointString(config.NearRPC), c1RPCEndpointString(config.TronRPC), c1RPCEndpointString(config.TronHTTP), suiGRPCWebString(config.SuiGRPCWeb))
}

func (config Config) GoString() string { return config.String() }

// Format writes the text of String for every fmt verb.
func (config Config) Format(state fmt.State, verb rune) {
	formatText(state, verb, config.String())
}

func c1ConfigOrigin(value, clientContractID string) string {
	if value == "" {
		value, err := generatedC1PublicDefault(clientContractID)
		if err != nil {
			return "[REDACTED]"
		}
		return publicOriginEndpoint(value)
	}
	return publicOriginEndpoint(value)
}

func defaultString(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}
