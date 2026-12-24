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
		return resolvedConfig{}, sdkError(ErrorConfig, "APIKey must not be empty; create an RPC key at https://dashboard.erpc.global/en/user/settings/rpc-keys, or set the endpoint of your own node, such as SolanaRPC")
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
	polygon, err := parseC1HostedEndpoint(defaultString(config.PolygonEndpoint, DefaultPolygonEndpoint), "PolygonEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	bsc, err := parseC1HostedEndpoint(defaultString(config.BscEndpoint, DefaultBscEndpoint), "BscEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	optimism, err := parseC1HostedEndpoint(defaultString(config.OptimismEndpoint, DefaultOptimismEndpoint), "OptimismEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	kaia, err := parseC1HostedEndpoint(defaultString(config.KaiaEndpoint, DefaultKaiaEndpoint), "KaiaEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	soneium, err := parseC1HostedEndpoint(defaultString(config.SoneiumEndpoint, DefaultSoneiumEndpoint), "SoneiumEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	monad, err := parseC1HostedEndpoint(defaultString(config.MonadEndpoint, DefaultMonadEndpoint), "MonadEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	hyperliquid, err := parseC1HostedEndpoint(defaultString(config.HyperliquidEndpoint, DefaultHyperliquidEndpoint), "HyperliquidEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	arc, err := parseC1HostedEndpoint(defaultString(config.ArcEndpoint, DefaultArcEndpoint), "ArcEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	robinhood, err := parseC1HostedEndpoint(defaultString(config.RobinhoodEndpoint, DefaultRobinhoodEndpoint), "RobinhoodEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	near, err := parseC1HostedEndpoint(defaultString(config.NearEndpoint, DefaultNearEndpoint), "NearEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	tron, err := parseC1HostedEndpoint(defaultString(config.TronEndpoint, DefaultTronEndpoint), "TronEndpoint")
	if err != nil {
		return resolvedConfig{}, err
	}
	sui, err := parseC1HostedEndpoint(defaultString(config.SuiEndpoint, DefaultSuiEndpoint), "SuiEndpoint")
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
	return resolvedConfig{
		apiKey: key, endpoint: endpoint, accountEndpoint: account,
		userEndpoint: user, headers: cloneHeaders(config.Headers), timeout: timeout,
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

// String shows the configuration without the key, the header values, and the paths of the
// endpoints.
func (config Config) String() string {
	apiKey := ""
	if strings.TrimSpace(config.APIKey) != "" {
		apiKey = "[REDACTED]"
	}
	return fmt.Sprintf("Config{APIKey:%q, Endpoint:%q, AvalancheEndpoint:%q, BaseEndpoint:%q, ArbitrumEndpoint:%q, PolygonEndpoint:%q, BscEndpoint:%q, OptimismEndpoint:%q, KaiaEndpoint:%q, SoneiumEndpoint:%q, MonadEndpoint:%q, HyperliquidEndpoint:%q, ArcEndpoint:%q, RobinhoodEndpoint:%q, NearEndpoint:%q, TronEndpoint:%q, SuiEndpoint:%q, AccountEndpoint:%q, UserEndpoint:%q, HeaderNames:%q, Timeout:%s, SolanaRPC:%v, EthereumRPC:%v, AvalancheCRPC:%v, BitcoinRPC:%s, BaseRPC:%s, ArbitrumRPC:%s, PolygonRPC:%s, BscRPC:%s, OptimismRPC:%s, KaiaRPC:%s, SoneiumRPC:%s, MonadRPC:%s, HyperliquidRPC:%s, ArcRPC:%s, RobinhoodRPC:%s, NearRPC:%s, TronRPC:%s, TronHTTP:%s, SuiGRPCWeb:%s}",
		apiKey, publicOriginEndpoint(config.Endpoint), publicOriginEndpoint(config.AvalancheEndpoint),
		publicOriginEndpoint(defaultString(config.BaseEndpoint, DefaultBaseEndpoint)), publicOriginEndpoint(defaultString(config.ArbitrumEndpoint, DefaultArbitrumEndpoint)),
		publicOriginEndpoint(defaultString(config.PolygonEndpoint, DefaultPolygonEndpoint)), publicOriginEndpoint(defaultString(config.BscEndpoint, DefaultBscEndpoint)),
		publicOriginEndpoint(defaultString(config.OptimismEndpoint, DefaultOptimismEndpoint)), publicOriginEndpoint(defaultString(config.KaiaEndpoint, DefaultKaiaEndpoint)),
		publicOriginEndpoint(defaultString(config.SoneiumEndpoint, DefaultSoneiumEndpoint)), publicOriginEndpoint(defaultString(config.MonadEndpoint, DefaultMonadEndpoint)),
		publicOriginEndpoint(defaultString(config.HyperliquidEndpoint, DefaultHyperliquidEndpoint)), publicOriginEndpoint(defaultString(config.ArcEndpoint, DefaultArcEndpoint)),
		publicOriginEndpoint(defaultString(config.RobinhoodEndpoint, DefaultRobinhoodEndpoint)), publicOriginEndpoint(defaultString(config.NearEndpoint, DefaultNearEndpoint)),
		publicOriginEndpoint(defaultString(config.TronEndpoint, DefaultTronEndpoint)), publicOriginEndpoint(defaultString(config.SuiEndpoint, DefaultSuiEndpoint)),
		publicOriginEndpoint(config.AccountEndpoint), publicOriginEndpoint(config.UserEndpoint),
		headerNames(config.Headers), config.Timeout, config.SolanaRPC, config.EthereumRPC, config.AvalancheCRPC,
		c1RPCEndpointString(config.BitcoinRPC), c1RPCEndpointString(config.BaseRPC), c1RPCEndpointString(config.ArbitrumRPC),
		c1RPCEndpointString(config.PolygonRPC), c1RPCEndpointString(config.BscRPC), c1RPCEndpointString(config.OptimismRPC),
		c1RPCEndpointString(config.KaiaRPC), c1RPCEndpointString(config.SoneiumRPC), c1RPCEndpointString(config.MonadRPC),
		c1RPCEndpointString(config.HyperliquidRPC), c1RPCEndpointString(config.ArcRPC), c1RPCEndpointString(config.RobinhoodRPC),
		c1RPCEndpointString(config.NearRPC), c1RPCEndpointString(config.TronRPC), c1RPCEndpointString(config.TronHTTP), suiGRPCWebString(config.SuiGRPCWeb))
}

// GoString returns the text of String.
func (config Config) GoString() string { return config.String() }

// Format writes the text of String for every fmt verb.
func (config Config) Format(state fmt.State, verb rune) {
	formatText(state, verb, config.String())
}

func defaultString(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}
