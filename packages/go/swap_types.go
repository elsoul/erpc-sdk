package erpc

// Requests and results of the swap client, and the values it passes between its
// own steps.

import "math/big"

// SwapFreshness controls the age and block-distance bounds for one quote.
// A nil field uses the SDK default. Pointers distinguish an explicit zero
// bound from an omitted field.
type SwapFreshness struct {
	MaxBlockAgeSeconds  *uint64 `json:"maxBlockAgeSeconds,omitempty"`
	MaxBlockLag         *uint64 `json:"maxBlockLag,omitempty"`
	MaxClockSkewSeconds *uint64 `json:"maxClockSkewSeconds,omitempty"`
}

// ExactInputQuoteRequest selects one catalogued pool and direction.
type ExactInputQuoteRequest struct {
	ChainID                 string         `json:"chainId"`
	PoolDefinitionID        string         `json:"poolDefinitionId"`
	InputTokenDeploymentID  string         `json:"inputTokenDeploymentId"`
	OutputTokenDeploymentID string         `json:"outputTokenDeploymentId"`
	AmountIn                string         `json:"amountIn"`
	Freshness               *SwapFreshness `json:"freshness,omitempty"`
}

// PrepareExactInputSwapRequest selects a reviewed ERC20-to-ERC20 execution
// capability and its caller-owned execution scalars. SlippageBps is kept as
// an interface so native fixture and JSON callers can be rejected at runtime
// for boolean or fractional values; integer Go values in the 0..9999 range
// are accepted.
type PrepareExactInputSwapRequest struct {
	ChainID                 string         `json:"chainId"`
	PoolDefinitionID        string         `json:"poolDefinitionId"`
	InputTokenDeploymentID  string         `json:"inputTokenDeploymentId"`
	OutputTokenDeploymentID string         `json:"outputTokenDeploymentId"`
	AmountIn                string         `json:"amountIn"`
	Freshness               *SwapFreshness `json:"freshness,omitempty"`
	Sender                  string         `json:"sender"`
	Recipient               string         `json:"recipient"`
	SlippageBps             any            `json:"slippageBps"`
	Deadline                string         `json:"deadline"`
}

// ExactInputSwapRequest is an alias for the execution request type.
type ExactInputSwapRequest = PrepareExactInputSwapRequest

// SwapPathEntry identifies one ERC20 token in the exact-input path.
type SwapPathEntry struct {
	TokenDeploymentID  string                  `json:"tokenDeploymentId"`
	Address            string                  `json:"address"`
	Standard           string                  `json:"standard"`
	RepresentationKind TokenRepresentationKind `json:"representationKind"`
}

// ExactInputSwapPathEntry is an alias for SwapPathEntry.
type ExactInputSwapPathEntry = SwapPathEntry

// EvmUnsignedTransaction is a chain-bound unsigned transaction envelope.
// It is intended for caller wallet conversion; the SDK never signs or sends
// this value.
type EvmUnsignedTransaction struct {
	Kind    string `json:"kind"`
	ChainID string `json:"chainId"`
	From    string `json:"from"`
	To      string `json:"to"`
	Data    string `json:"data"`
	Value   string `json:"value"`
}

// SwapAllowance describes the allowance required by a prepared swap. The
// caller controls any allowance transaction and policy.
type SwapAllowance struct {
	TokenDeploymentID string `json:"tokenDeploymentId"`
	TokenAddress      string `json:"tokenAddress"`
	Owner             string `json:"owner"`
	Spender           string `json:"spender"`
	RequiredAmount    string `json:"requiredAmount"`
}

// ExactInputSwapPreparation is an unsigned ERC20-to-ERC20 router
// preparation built from a fresh quote and reviewed execution capability.
type ExactInputSwapPreparation struct {
	PreparationKind           string                    `json:"preparationKind"`
	ExecutionCapabilityID     string                    `json:"executionCapabilityId"`
	ExecutionCapabilityDigest string                    `json:"executionCapabilityDigest"`
	Quote                     ExactInputQuoteResult     `json:"quote"`
	MinimumAmountOut          string                    `json:"minimumAmountOut"`
	SlippageBps               uint64                    `json:"slippageBps"`
	Deadline                  string                    `json:"deadline"`
	Recipient                 string                    `json:"recipient"`
	Path                      []ExactInputSwapPathEntry `json:"path"`
	Transaction               EvmUnsignedTransaction    `json:"transaction"`
	Allowance                 SwapAllowance             `json:"allowance"`
}

// PrepareExactInputSwapResult is an alias for the preparation result.
type PrepareExactInputSwapResult = ExactInputSwapPreparation

// SwapPreparation is an alias for callers preferring a shorter result name.
type SwapPreparation = ExactInputSwapPreparation

// ExactInputSwapSimulation is the result of a successful router simulation.
type ExactInputSwapSimulation struct {
	SimulationKind   string                    `json:"simulationKind"`
	Preparation      ExactInputSwapPreparation `json:"preparation"`
	Snapshot         EvmBlockSnapshot          `json:"snapshot"`
	CurrentAllowance string                    `json:"currentAllowance"`
	Amounts          []string                  `json:"amounts"`
	AmountOut        string                    `json:"amountOut"`
}

// SimulateExactInputSwapResult is an alias for the simulation result.
type SimulateExactInputSwapResult = ExactInputSwapSimulation

// SwapSimulation is an alias for callers preferring a shorter result name.
type SwapSimulation = ExactInputSwapSimulation

// SwapQuoteRequest is an alias for the exact-input request type.
type SwapQuoteRequest = ExactInputQuoteRequest

// QuoteFee is the fee fraction charged by the pool adapter.
type QuoteFee struct {
	Numerator   string `json:"numerator"`
	Denominator string `json:"denominator"`
}

// EvmBlockSnapshot identifies the block used for every state read.
type EvmBlockSnapshot struct {
	Kind           string `json:"kind"`
	BlockNumber    string `json:"blockNumber"`
	BlockHash      string `json:"blockHash"`
	BlockTimestamp string `json:"blockTimestamp"`
}

// ExactInputQuoteResult contains a deterministic decimal-string quote.
type ExactInputQuoteResult struct {
	QuoteKind               string           `json:"quoteKind"`
	ChainID                 string           `json:"chainId"`
	PoolDefinitionID        string           `json:"poolDefinitionId"`
	DexDeploymentID         string           `json:"dexDeploymentId"`
	AdapterKind             string           `json:"adapterKind"`
	InputTokenDeploymentID  string           `json:"inputTokenDeploymentId"`
	OutputTokenDeploymentID string           `json:"outputTokenDeploymentId"`
	AmountIn                string           `json:"amountIn"`
	AmountOut               string           `json:"amountOut"`
	Fee                     QuoteFee         `json:"fee"`
	Snapshot                EvmBlockSnapshot `json:"snapshot"`
	TokenCatalogDigest      string           `json:"tokenCatalogDigest"`
	DexCatalogDigest        string           `json:"dexCatalogDigest"`
}

type normalizedFreshness struct {
	maxBlockAgeSeconds  uint64
	maxBlockLag         uint64
	maxClockSkewSeconds uint64
}

type normalizedSwapRequest struct {
	chainID                 string
	poolDefinitionID        string
	inputTokenDeploymentID  string
	outputTokenDeploymentID string
	amountInText            string
	amountIn                *big.Int
	freshness               normalizedFreshness
	pool                    PoolDefinition
	dex                     DexDeployment
	input                   TokenDeployment
	output                  TokenDeployment
}

type normalizedExecutionRequest struct {
	normalized    normalizedSwapRequest
	sender        string
	recipient     string
	slippageBps   uint64
	deadline      string
	deadlineValue *big.Int
}

type swapExecutionCapability struct {
	SwapExecutionCapabilityID      string `json:"swapExecutionCapabilityId"`
	ChainID                        string `json:"chainId"`
	DexDeploymentID                string `json:"dexDeploymentId"`
	PoolDefinitionID               string `json:"poolDefinitionId"`
	FactoryAddress                 string `json:"factoryAddress"`
	RouterAddress                  string `json:"routerAddress"`
	RouterKind                     string `json:"routerKind"`
	AdapterKind                    string `json:"adapterKind"`
	Token0DeploymentID             string `json:"token0DeploymentId"`
	Token0Address                  string `json:"token0Address"`
	Token0Standard                 string `json:"token0Standard"`
	Token1DeploymentID             string `json:"token1DeploymentId"`
	Token1Address                  string `json:"token1Address"`
	Token1Standard                 string `json:"token1Standard"`
	WrappedNativeTokenDeploymentID string `json:"wrappedNativeTokenDeploymentId"`
	WrappedNativeTokenAddress      string `json:"wrappedNativeTokenAddress"`
	WrappedNativeFunctionSelector  string `json:"wrappedNativeFunctionSelector"`
	FunctionKind                   string `json:"functionKind"`
	FunctionSignature              string `json:"functionSignature"`
	FunctionSelector               string `json:"functionSelector"`
	Status                         string `json:"status"`
}

// swapQuoteAt is a quote with the block it was read at, and its output amount
// as a number.
type swapQuoteAt struct {
	block     swapHeader
	amountOut *big.Int
	result    ExactInputQuoteResult
}

type preparedExecutionContext struct {
	normalized  normalizedExecutionRequest
	capability  swapExecutionCapability
	transport   *httpRPCTransport
	quote       swapQuoteAt
	preparation ExactInputSwapPreparation
}

type swapHeader struct {
	number    *big.Int
	hash      string
	timestamp *big.Int
}

type swapReserves struct {
	reserve0 *big.Int
	reserve1 *big.Int
}

type evmSwapState struct {
	initial          swapHeader
	latestAfterReads swapHeader
	reserves         swapReserves
}
