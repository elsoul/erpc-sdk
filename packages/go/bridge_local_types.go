package erpc

// Configuration, requests, plans, and results of the local build, with the
// program addresses and limits it relies on.

import "fmt"

const (
	localMayanReferenceCommit         = "c4c98031aaad9264d17630d7b4de0cb18688cf78"
	localMayanOracleSDKVersion        = "15_2_2"
	localSourceSwapEndpoint           = "https://price-api.mayan.finance/v3"
	localEthereumForwarderProvider    = "0x337685fdaB40D39bd02028545a4FfA7D287cC3E2"
	localSolanaTokenProgram           = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
	localSolanaAssociatedTokenProgram = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
	localSolanaSystemProgram          = "11111111111111111111111111111111"
	localSolanaSysvarRent             = "SysvarRent111111111111111111111111111111111"
	localSolanaComputeBudgetProgram   = "ComputeBudget111111111111111111111111111111"
	localSolanaCPIProxyProgram        = "D8C8iW6zmoKg5TRr8nQ7h14TMWqQX8FiBdj2ju5MF3wa"
	localSolanaAnchorEventAuthority   = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf"
	localSolanaFeeManagerProgram      = "5VtQHnhs2pfVEr68qQsbTRwKh4JV5GTu9mBHgHFxpHeQ"
	localSolanaMainnetGenesis         = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"
	localSolanaMayanLookupTable       = "Ff3yi1meWQQ19VPZMzGg6H8JQQeRudiV7QtVtyzJyoht"
	localSolanaLookupTableOwner       = "AddressLookupTab1e1111111111111111111111111"
	localSolanaRouteV2Discriminator   = "bb64facc31c4af14"
	localSolanaInitOrderDiscriminator = "204c290c27a284db"
	localMaxRouterCalldataBytes       = 16 * 1024
	localMaxSolanaSwapAccounts        = 64
	localMaxSolanaSwapDataBytes       = 4096
	localMaxLookupTables              = 8
	localMaxLookupTableAddresses      = 256
	localMaxSolanaTransactionBytes    = 1232
	localMaxLocalResponseBytes        = 1024 * 1024

	// localSolanaLighthouseProgram compares accounts with given values, and writes nothing. Nobody
	// can change this program.
	localSolanaLighthouseProgram = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"
	// localSolanaAccountReadBytes is how much of each account of a route is read. A token account
	// has 165 bytes.
	localSolanaAccountReadBytes = 1024
	// localSolanaLamportBudget is what an order may take of the wallet's SOL, for the rent of its
	// accounts and the fees.
	localSolanaLamportBudget = 10_000_000

	// Chainlink EUR / USD on Ethereum. A new value comes at least once a day.
	localEthereumEuroPriceFeed         = "0xb49f677943bc038e9857d61e7d053caa2c1734c1"
	localEthereumPriceMaxAgeSeconds    = 90_000
	localChainlinkLatestRoundDataInput = "0xfeaf968c"
	// Pyth EURC / USD on Solana. A new value comes about every minute.
	localSolanaEURCPriceAccount    = "HyBsZY1UiGttbQ3ppBmnFVss9rmDAEvEbtYxdfjNAqBZ"
	localSolanaEURCPriceFeed       = "76fa85158bf14ede77087fe3ae472f66213f6ea2f5b411cb2de472794990fa5c"
	localSolanaPriceDiscriminator  = "22f123639d7ef4cd"
	localSolanaPythReceiverProgram = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"
	localSolanaPriceMaxAgeSeconds  = 3_600
	// localPriceAllowanceBPS is how far below the price the least USDC may be, beside the slippage
	// that the caller chose.
	localPriceAllowanceBPS = 100

	// localMaxOrderSeconds is how long an order may lock the tokens. The provider's own orders last
	// less than an hour.
	localMaxOrderSeconds = 86_400
	// localRefundFeeAllowance is what a refund may cost beside the share that the caller already
	// agreed to lose: 10 USDC.
	localRefundFeeAllowance = 10_000_000
)

// MayanSwiftV2LocalBuildConfig configures anonymous source-swap preparation
// and the caller-owned source-chain RPC used for local unsigned builds.
type MayanSwiftV2LocalBuildConfig struct {
	SourceSwapEndpoint string             `json:"sourceSwapEndpoint,omitempty"`
	EthereumRPC        *RPCEndpointConfig `json:"ethereumRpc,omitempty"`
	SolanaRPC          *RPCEndpointConfig `json:"solanaRpc,omitempty"`
}

// String shows the origins of the endpoints and the names of the headers.
func (c MayanSwiftV2LocalBuildConfig) String() string {
	return fmt.Sprintf("MayanSwiftV2LocalBuildConfig{SourceSwapEndpoint:%q, EthereumRPC:%s, SolanaRPC:%s}",
		printedOrigin(c.SourceSwapEndpoint), c1RPCEndpointString(c.EthereumRPC), c1RPCEndpointString(c.SolanaRPC))
}

// GoString returns the text of String.
func (c MayanSwiftV2LocalBuildConfig) GoString() string { return c.String() }

// Format writes the text of String for every fmt verb.
func (c MayanSwiftV2LocalBuildConfig) Format(state fmt.State, verb rune) {
	formatText(state, verb, c.String())
}

// MayanSwiftV2LocalContext is the complete caller-supplied local order
// context. orderNonce is public entropy supplied by the caller, never a key.
type MayanSwiftV2LocalContext struct {
	Quote              MayanSwiftV2Quote `json:"quote"`
	SwapperAddress     string            `json:"swapperAddress"`
	DestinationAddress string            `json:"destinationAddress"`
	OrderNonce         string            `json:"orderNonce"`
}

// MayanSwiftV2LocalSourceSwapInstructionAccount is an account that a Solana instruction uses.
type MayanSwiftV2LocalSourceSwapInstructionAccount struct {
	Pubkey     string `json:"pubkey"`
	IsSigner   bool   `json:"isSigner"`
	IsWritable bool   `json:"isWritable"`
}

// MayanSwiftV2LocalSourceSwapInstruction is a Solana instruction of a source swap.
type MayanSwiftV2LocalSourceSwapInstruction struct {
	ProgramID  string                                          `json:"programId"`
	Accounts   []MayanSwiftV2LocalSourceSwapInstructionAccount `json:"accounts"`
	DataBase64 string                                          `json:"dataBase64"`
}

// MayanSwiftV2LocalSourceSwapPlan is the closed source-swap union. Optional
// fields are omitted for the direct-USDC none variant.
type MayanSwiftV2LocalSourceSwapPlan struct {
	Kind                        string                                   `json:"kind"`
	RouterAddress               string                                   `json:"routerAddress,omitempty"`
	Calldata                    string                                   `json:"calldata,omitempty"`
	Instructions                []MayanSwiftV2LocalSourceSwapInstruction `json:"instructions,omitempty"`
	AddressLookupTableAddresses []string                                 `json:"addressLookupTableAddresses,omitzero"`
	RawResponseSHA256           string                                   `json:"rawResponseSha256,omitempty"`
	RawProviderSourceSwapJSON   string                                   `json:"rawProviderSourceSwapJson,omitempty"`
}

// MayanSwiftV2LocalSourceSwapNone is the form of MayanSwiftV2LocalSourceSwapPlan for USDC,
// which needs no source swap.
type MayanSwiftV2LocalSourceSwapNone struct {
	Kind string `json:"kind"`
}

// MayanSwiftV2LocalSourceSwapEVMRouter is the form of MayanSwiftV2LocalSourceSwapPlan for a
// swap on Ethereum.
type MayanSwiftV2LocalSourceSwapEVMRouter struct {
	Kind                      string `json:"kind"`
	RouterAddress             string `json:"routerAddress"`
	Calldata                  string `json:"calldata"`
	RawResponseSHA256         string `json:"rawResponseSha256"`
	RawProviderSourceSwapJSON string `json:"rawProviderSourceSwapJson"`
}

// MayanSwiftV2LocalSourceSwapEvmRouter is the idiomatic Go spelling kept
// alongside the EVM acronym spelling for callers following the cross-language
// API names.
type MayanSwiftV2LocalSourceSwapEvmRouter = MayanSwiftV2LocalSourceSwapEVMRouter

// MayanSwiftV2LocalSourceSwapSolanaJupiter is the form of MayanSwiftV2LocalSourceSwapPlan for
// a swap on Solana.
type MayanSwiftV2LocalSourceSwapSolanaJupiter struct {
	Kind                        string                                   `json:"kind"`
	Instructions                []MayanSwiftV2LocalSourceSwapInstruction `json:"instructions"`
	AddressLookupTableAddresses []string                                 `json:"addressLookupTableAddresses"`
	RawResponseSHA256           string                                   `json:"rawResponseSha256"`
	RawProviderSourceSwapJSON   string                                   `json:"rawProviderSourceSwapJson"`
}

// MayanSwiftV2SourceSwapPlan is the plan that PrepareSourceSwap makes for one order, and that
// BuildLocalUnsigned takes.
type MayanSwiftV2SourceSwapPlan struct {
	PlanKind                     string                          `json:"planKind"`
	ProviderID                   string                          `json:"providerId"`
	CapabilityID                 string                          `json:"capabilityId"`
	SourceChainID                string                          `json:"sourceChainId"`
	DestinationChainID           string                          `json:"destinationChainId"`
	SourceTokenDeploymentID      string                          `json:"sourceTokenDeploymentId"`
	DestinationTokenDeploymentID string                          `json:"destinationTokenDeploymentId"`
	QuoteID                      string                          `json:"quoteId"`
	RawQuoteSHA256               string                          `json:"rawQuoteSha256"`
	OrderNonce                   string                          `json:"orderNonce"`
	SwapperAddress               string                          `json:"swapperAddress"`
	DestinationAddress           string                          `json:"destinationAddress"`
	OrderHash                    string                          `json:"orderHash"`
	QuoteBindingHash             string                          `json:"quoteBindingHash"`
	MinimumIntermediateAmount    string                          `json:"minimumIntermediateAmount"`
	SourceSwap                   MayanSwiftV2LocalSourceSwapPlan `json:"sourceSwap"`
	PlanHash                     string                          `json:"planHash"`
}

// MayanSwiftV2LocalBuildRequest is an order with its plan. Give it the values that
// PrepareSourceSwap got.
type MayanSwiftV2LocalBuildRequest struct {
	Quote              MayanSwiftV2Quote          `json:"quote"`
	SwapperAddress     string                     `json:"swapperAddress"`
	DestinationAddress string                     `json:"destinationAddress"`
	OrderNonce         string                     `json:"orderNonce"`
	SourceSwapPlan     MayanSwiftV2SourceSwapPlan `json:"sourceSwapPlan"`
	// MinimumSourceUsdcAmount is the least USDC, in its smallest units, that the swap of your EURC
	// may give. When it is empty, the SDK compares the quote with a price that it reads from the
	// source chain.
	MinimumSourceUsdcAmount string `json:"minimumSourceUsdcAmount,omitempty"`
}

// MayanSwiftV2LocalEVMCodeEvidence is the hash of the code that the source RPC returned for a
// contract.
type MayanSwiftV2LocalEVMCodeEvidence struct {
	Address   string `json:"address"`
	Keccak256 string `json:"keccak256"`
}

// MayanSwiftV2LocalEvmCodeEvidence is the idiomatic Go spelling kept
// alongside the EVM acronym spelling for callers following the wire contract.
type MayanSwiftV2LocalEvmCodeEvidence = MayanSwiftV2LocalEVMCodeEvidence

// MayanSwiftV2LocalSourceRPCEvidence uses one nullable-field envelope so the
// EVM and Solana JSON projections retain their exact field sets.
type MayanSwiftV2LocalSourceRPCEvidence struct {
	Kind                 string                                 `json:"kind"`
	RPCChainID           string                                 `json:"rpcChainId,omitempty"`
	Code                 []MayanSwiftV2LocalEVMCodeEvidence     `json:"code,omitempty"`
	GenesisHash          string                                 `json:"genesisHash,omitempty"`
	BlockhashContextSlot string                                 `json:"blockhashContextSlot,omitempty"`
	AccountContextSlot   string                                 `json:"accountContextSlot,omitempty"`
	RecentBlockhash      string                                 `json:"recentBlockhash,omitempty"`
	LastValidBlockHeight string                                 `json:"lastValidBlockHeight,omitempty"`
	LookupTables         []MayanSwiftV2LocalLookupTableEvidence `json:"lookupTables,omitempty"`
}

// These aliases expose the per-chain names used by the other SDKs while the
// Go wire representation remains one nullable-field envelope.
type MayanSwiftV2LocalEvmRpcEvidence = MayanSwiftV2LocalSourceRPCEvidence

// MayanSwiftV2LocalSolanaRpcEvidence is another name of MayanSwiftV2LocalSourceRPCEvidence.
type MayanSwiftV2LocalSolanaRpcEvidence = MayanSwiftV2LocalSourceRPCEvidence

// MayanSwiftV2LocalSourceRpcEvidence is another name of MayanSwiftV2LocalSourceRPCEvidence.
type MayanSwiftV2LocalSourceRpcEvidence = MayanSwiftV2LocalSourceRPCEvidence

// MayanSwiftV2LocalLookupTableEvidence is the hash of the data that the source RPC returned
// for an address lookup table.
type MayanSwiftV2LocalLookupTableEvidence struct {
	Address    string `json:"address"`
	DataSHA256 string `json:"dataSha256"`
}

// MayanSwiftV2LocalConstruction says how a MayanSwiftV2LocalBuild was made, and what the
// source RPC returned for it.
type MayanSwiftV2LocalConstruction struct {
	Mode                      string                             `json:"mode"`
	ReferenceCommit           string                             `json:"referenceCommit"`
	OrderNonce                string                             `json:"orderNonce"`
	OrderHash                 string                             `json:"orderHash"`
	MinimumIntermediateAmount string                             `json:"minimumIntermediateAmount"`
	EffectiveDependencies     []string                           `json:"effectiveDependencies"`
	SourceRPCEvidence         MayanSwiftV2LocalSourceRPCEvidence `json:"sourceRpcEvidence"`
}

// MayanSwiftV2LocalBuildValidation says what BuildLocalUnsigned checked, and what it did not.
type MayanSwiftV2LocalBuildValidation struct {
	Level                              string `json:"level"`
	QuoteSignatureLocallyVerified      bool   `json:"quoteSignatureLocallyVerified"`
	PlanBindingLocallyVerified         bool   `json:"planBindingLocallyVerified"`
	TransactionBytesLocallyConstructed bool   `json:"transactionBytesLocallyConstructed"`
	SettlementLocallyVerified          bool   `json:"settlementLocallyVerified"`
}

// MayanSwiftV2LocalBuild is the unsigned transaction that BuildLocalUnsigned made, and how it
// was made. The caller signs and sends it.
type MayanSwiftV2LocalBuild struct {
	BuildKind          string                           `json:"buildKind"`
	ProviderID         string                           `json:"providerId"`
	CapabilityID       string                           `json:"capabilityId"`
	Quote              MayanSwiftV2Quote                `json:"quote"`
	SourceChainID      string                           `json:"sourceChainId"`
	DestinationChainID string                           `json:"destinationChainId"`
	SourceSwapPlan     MayanSwiftV2SourceSwapPlan       `json:"sourceSwapPlan"`
	Transaction        MayanSwiftV2UnsignedTransaction  `json:"transaction"`
	Allowance          *MayanSwiftV2Allowance           `json:"allowance"`
	Construction       MayanSwiftV2LocalConstruction    `json:"construction"`
	Validation         MayanSwiftV2LocalBuildValidation `json:"validation"`
}

type mayanSwiftV2LocalRuntime struct {
	client *MayanSwiftV2BridgeClient
	clock  func() int64
}

func normalizeMayanSwiftV2LocalBuildConfig(config *MayanSwiftV2LocalBuildConfig) (*MayanSwiftV2LocalBuildConfig, error) {
	if config == nil {
		return nil, nil
	}
	copyConfig := *config
	if copyConfig.SourceSwapEndpoint == "" {
		copyConfig.SourceSwapEndpoint = localSourceSwapEndpoint
	}
	cloneEndpoint := func(endpoint *RPCEndpointConfig) *RPCEndpointConfig {
		if endpoint == nil {
			return nil
		}
		result := &RPCEndpointConfig{HTTPURL: endpoint.HTTPURL, WebSocketURL: endpoint.WebSocketURL}
		result.Headers = endpoint.Headers.Clone()
		return result
	}
	copyConfig.EthereumRPC = cloneEndpoint(config.EthereumRPC)
	copyConfig.SolanaRPC = cloneEndpoint(config.SolanaRPC)
	return &copyConfig, nil
}
