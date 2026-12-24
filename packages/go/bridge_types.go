package erpc

// Configuration, requests, and results of the bridge client.

import (
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

// MayanSwiftV2BridgeConfig configures the standalone provider endpoints.
// Empty endpoints and timeout use the documented defaults.  BuilderAPIKey is
// sent only to POST /build and is never read from the environment.
type MayanSwiftV2BridgeConfig struct {
	BuilderEndpoint           string
	ExplorerEndpoint          string
	BuilderAPIKey             string
	AllowUnauthenticatedBuild bool
	// MinimumQuoteValiditySeconds is nil for the 60-second default.  A
	// non-nil pointer to zero explicitly disables the extra validity margin.
	MinimumQuoteValiditySeconds *uint64
	Timeout                     time.Duration
	HTTPClient                  *http.Client

	// These spelling aliases keep the public Go surface tolerant of callers
	// that use the non-initialism form.  They are otherwise equivalent.
	BuilderApiKey string
	HttpClient    *http.Client
	// LocalBuild configures explicit local source-swap preparation and
	// source-chain RPC construction. It never enables hosted /build fallback.
	LocalBuild *MayanSwiftV2LocalBuildConfig
}

// String shows the configuration without the key and the paths of the endpoints.
func (c MayanSwiftV2BridgeConfig) String() string {
	key := ""
	if c.BuilderAPIKey != "" || c.BuilderApiKey != "" {
		key = "[REDACTED]"
	}
	client := ""
	if c.HTTPClient != nil || c.HttpClient != nil {
		client = "[configured]"
	}
	minimum := "<default>"
	if c.MinimumQuoteValiditySeconds != nil {
		minimum = strconv.FormatUint(*c.MinimumQuoteValiditySeconds, 10)
	}
	local := ""
	if c.LocalBuild != nil {
		local = "[configured]"
	}
	return fmt.Sprintf("MayanSwiftV2BridgeConfig{BuilderEndpoint:%q ExplorerEndpoint:%q BuilderAPIKey:%q AllowUnauthenticatedBuild:%t MinimumQuoteValiditySeconds:%q Timeout:%s HTTPClient:%q LocalBuild:%q}",
		printedOrigin(c.BuilderEndpoint), printedOrigin(c.ExplorerEndpoint), key, c.AllowUnauthenticatedBuild,
		minimum, c.Timeout, client, local)
}

// GoString returns the text of String.
func (c MayanSwiftV2BridgeConfig) GoString() string { return c.String() }

// Format writes the text of String for every fmt verb.
func (c MayanSwiftV2BridgeConfig) Format(state fmt.State, verb rune) {
	formatText(state, verb, c.String())
}

type normalizedBridgeConfig struct {
	builderEndpoint  *url.URL
	explorerEndpoint *url.URL
	builderAPIKey    string
	allowBuild       bool
	quoteValidity    uint64
	timeout          time.Duration
	httpClient       *http.Client
	localBuild       *MayanSwiftV2LocalBuildConfig
}

// MayanSwiftV2QuoteRequest selects one of the four exact native EURC or USDC
// directions.
type MayanSwiftV2QuoteRequest struct {
	SourceChainID                string `json:"sourceChainId"`
	DestinationChainID           string `json:"destinationChainId"`
	SourceTokenDeploymentID      string `json:"sourceTokenDeploymentId"`
	DestinationTokenDeploymentID string `json:"destinationTokenDeploymentId"`
	AmountIn                     string `json:"amountIn"`
	SlippageBps                  uint64 `json:"slippageBps"`
}

// MayanSwiftV2SourceSwap describes the provider-selected source-side USDC
// conversion.  intermediateTokenStandard intentionally uses provider wire
// spelling ("erc20" or "spl"), while catalog records use "spl-token".
type MayanSwiftV2SourceSwap struct {
	Required                      bool   `json:"required"`
	InputTokenDeploymentID        string `json:"inputTokenDeploymentId"`
	IntermediateTokenDeploymentID string `json:"intermediateTokenDeploymentId"`
	IntermediateTokenAddress      string `json:"intermediateTokenAddress"`
	IntermediateTokenStandard     string `json:"intermediateTokenStandard"`
	IntermediateTokenDecimals     uint8  `json:"intermediateTokenDecimals"`
	ProviderMinimumAmount         string `json:"providerMinimumAmount"`
	// Direct USDC routes have no router. These pointers intentionally omit
	// omitempty so their JSON keys are emitted as explicit null values.
	RouterKind    *string `json:"routerKind"`
	RouterAddress *string `json:"routerAddress"`
}

// MayanSwiftV2Quote is the normalized provider-signed quote.  The signature
// is retained and disclosed, but is not cryptographically verified locally.
type MayanSwiftV2Quote struct {
	QuoteKind                    string                 `json:"quoteKind"`
	ProviderID                   string                 `json:"providerId"`
	SourceChainID                string                 `json:"sourceChainId"`
	DestinationChainID           string                 `json:"destinationChainId"`
	SourceTokenDeploymentID      string                 `json:"sourceTokenDeploymentId"`
	DestinationTokenDeploymentID string                 `json:"destinationTokenDeploymentId"`
	AmountIn                     string                 `json:"amountIn"`
	ExpectedAmountOut            string                 `json:"expectedAmountOut"`
	MinimumAmountOut             string                 `json:"minimumAmountOut"`
	MinimumReceived              string                 `json:"minimumReceived"`
	Deadline                     string                 `json:"deadline"`
	SlippageBps                  uint64                 `json:"slippageBps"`
	QuoteID                      string                 `json:"quoteId"`
	ProviderSignature            string                 `json:"providerSignature"`
	SourceSwap                   MayanSwiftV2SourceSwap `json:"sourceSwap"`
	Dependencies                 []string               `json:"dependencies"`
	QuoteVerification            string                 `json:"quoteVerification"`
	RawSignedQuoteJSON           string                 `json:"rawSignedQuoteJson"`
}

// MayanSwiftV2QuoteResult is the result of a quote call.
type MayanSwiftV2QuoteResult = []MayanSwiftV2Quote

// MayanSwiftV2UnsignedTransaction is a chain-bound unsigned transaction.
// EVM fields are populated for an Ethereum source and Solana fields for a
// Solana source.  The omitted fields are excluded from JSON output.
type MayanSwiftV2UnsignedTransaction struct {
	Kind              string `json:"kind"`
	ChainID           string `json:"chainId"`
	From              string `json:"from,omitempty"`
	To                string `json:"to,omitempty"`
	Data              string `json:"data,omitempty"`
	Value             string `json:"value,omitempty"`
	FeePayer          string `json:"feePayer,omitempty"`
	TransactionBase64 string `json:"transactionBase64,omitempty"`
}

// Aliases expose the two concrete transaction names used by the other SDKs.
type MayanEvmUnsignedTransaction = MayanSwiftV2UnsignedTransaction

// MayanSolanaUnsignedTransaction is another name of MayanSwiftV2UnsignedTransaction.
type MayanSolanaUnsignedTransaction = MayanSwiftV2UnsignedTransaction

// MayanSwiftV2BuildValidation states exactly what this adapter checked.
type MayanSwiftV2BuildValidation struct {
	Level                               string `json:"level"`
	QuoteSignatureLocallyVerified       bool   `json:"quoteSignatureLocallyVerified"`
	TransactionSemanticsLocallyVerified bool   `json:"transactionSemanticsLocallyVerified"`
	SettlementLocallyVerified           bool   `json:"settlementLocallyVerified"`
}

// MayanSwiftV2Allowance identifies the caller-owned ERC20 allowance needed by
// an Ethereum-source build.  The adapter never creates or sends approval data.
type MayanSwiftV2Allowance struct {
	TokenDeploymentID string `json:"tokenDeploymentId"`
	TokenAddress      string `json:"tokenAddress"`
	Owner             string `json:"owner"`
	Spender           string `json:"spender"`
	RequiredAmount    string `json:"requiredAmount"`
}

// MayanSwiftV2Build is an unsigned, structurally checked provider build.
type MayanSwiftV2Build struct {
	BuildKind            string                          `json:"buildKind"`
	ProviderID           string                          `json:"providerId"`
	Quote                MayanSwiftV2Quote               `json:"quote"`
	SourceChainID        string                          `json:"sourceChainId"`
	DestinationChainID   string                          `json:"destinationChainId"`
	Transaction          MayanSwiftV2UnsignedTransaction `json:"transaction"`
	Allowance            *MayanSwiftV2Allowance          `json:"allowance"`
	Validation           MayanSwiftV2BuildValidation     `json:"validation"`
	RawProviderBuildJSON string                          `json:"rawProviderBuildJson"`
}

// MayanSwiftV2BuildResult is another name of MayanSwiftV2Build.
type MayanSwiftV2BuildResult = MayanSwiftV2Build

// MayanSwiftV2BuildRequest supplies caller addresses for a previously
// returned quote.
type MayanSwiftV2BuildRequest struct {
	Quote              MayanSwiftV2Quote `json:"quote"`
	SwapperAddress     string            `json:"swapperAddress"`
	DestinationAddress string            `json:"destinationAddress"`
	RefundAddress      *string           `json:"refundAddress,omitempty"`
}

// MayanSwiftV2BuildUnsignedRequest is another name of MayanSwiftV2BuildRequest.
type MayanSwiftV2BuildUnsignedRequest = MayanSwiftV2BuildRequest

// MayanSwiftV2StatusRequest identifies a source transaction for Explorer.
type MayanSwiftV2StatusRequest struct {
	SourceChainID         string `json:"sourceChainId"`
	SourceTransactionHash string `json:"sourceTransactionHash"`
}

// MayanSwiftV2Status is a read-only provider-indexed status.
type MayanSwiftV2Status struct {
	StatusKind            string  `json:"statusKind"`
	ProviderID            string  `json:"providerId"`
	SourceChainID         string  `json:"sourceChainId"`
	SourceTransactionHash string  `json:"sourceTransactionHash"`
	State                 string  `json:"state"`
	ProviderClientStatus  string  `json:"providerClientStatus"`
	ProviderStatus        *string `json:"providerStatus"`
	StatusVerification    string  `json:"statusVerification"`
	RawProviderStatusJSON string  `json:"rawProviderStatusJson"`
}

// MayanSwiftV2StatusResult is another name of MayanSwiftV2Status.
type MayanSwiftV2StatusResult = MayanSwiftV2Status

// BridgeClient is another name of MayanSwiftV2BridgeClient.
type BridgeClient = MayanSwiftV2BridgeClient
