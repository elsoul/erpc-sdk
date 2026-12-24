package erpc

// Error types, codes, and messages for swap quotes and swap executions.

// SwapQuoteErrorCode is a stable local validation code for an exact-input
// quote. Transport, timeout, cancellation, and JSON-RPC errors are returned
// directly from the configured RPC transport and do not use this type.
type SwapQuoteErrorCode string

const (
	SwapQuoteInvalidArgument       SwapQuoteErrorCode = "SWAP_INVALID_ARGUMENT"
	SwapQuoteUnsupportedChain      SwapQuoteErrorCode = "SWAP_UNSUPPORTED_CHAIN"
	SwapQuoteUnknownPool           SwapQuoteErrorCode = "SWAP_UNKNOWN_POOL"
	SwapQuoteChainMismatch         SwapQuoteErrorCode = "SWAP_CHAIN_MISMATCH"
	SwapQuoteInvalidPoolState      SwapQuoteErrorCode = "SWAP_INVALID_POOL_STATE"
	SwapQuoteUnknownToken          SwapQuoteErrorCode = "SWAP_UNKNOWN_TOKEN"
	SwapQuoteTokenNotActive        SwapQuoteErrorCode = "SWAP_TOKEN_NOT_ACTIVE"
	SwapQuoteUnsupportedStandard   SwapQuoteErrorCode = "SWAP_UNSUPPORTED_TOKEN_STANDARD"
	SwapQuotePoolTokenMismatch     SwapQuoteErrorCode = "SWAP_POOL_TOKEN_MISMATCH"
	SwapQuoteUnsupportedAdapter    SwapQuoteErrorCode = "SWAP_UNSUPPORTED_ADAPTER"
	SwapQuoteUnsupportedToken      SwapQuoteErrorCode = "SWAP_UNSUPPORTED_TOKEN"
	SwapQuoteProgramMismatch       SwapQuoteErrorCode = "SWAP_PROGRAM_MISMATCH"
	SwapQuoteStateStale            SwapQuoteErrorCode = "SWAP_STATE_STALE"
	SwapQuoteInsufficientLiquidity SwapQuoteErrorCode = "SWAP_INSUFFICIENT_LIQUIDITY"
	SwapQuoteArithmetic            SwapQuoteErrorCode = "SWAP_ARITHMETIC"

	// The prefixed spellings are convenient when code shares the identifiers
	// with another SDK language or a wire-level error map.
	SWAP_INVALID_ARGUMENT           = SwapQuoteInvalidArgument
	SWAP_UNSUPPORTED_CHAIN          = SwapQuoteUnsupportedChain
	SWAP_UNKNOWN_POOL               = SwapQuoteUnknownPool
	SWAP_CHAIN_MISMATCH             = SwapQuoteChainMismatch
	SWAP_INVALID_POOL_STATE         = SwapQuoteInvalidPoolState
	SWAP_UNKNOWN_TOKEN              = SwapQuoteUnknownToken
	SWAP_TOKEN_NOT_ACTIVE           = SwapQuoteTokenNotActive
	SWAP_UNSUPPORTED_TOKEN_STANDARD = SwapQuoteUnsupportedStandard
	SWAP_POOL_TOKEN_MISMATCH        = SwapQuotePoolTokenMismatch
	SWAP_UNSUPPORTED_ADAPTER        = SwapQuoteUnsupportedAdapter
	SWAP_UNSUPPORTED_TOKEN          = SwapQuoteUnsupportedToken
	SWAP_PROGRAM_MISMATCH           = SwapQuoteProgramMismatch
	SWAP_STATE_STALE                = SwapQuoteStateStale
	SWAP_INSUFFICIENT_LIQUIDITY     = SwapQuoteInsufficientLiquidity
	SWAP_ARITHMETIC                 = SwapQuoteArithmetic
)

var swapQuoteMessages = map[SwapQuoteErrorCode]string{
	SwapQuoteInvalidArgument:       "Swap request is invalid",
	SwapQuoteUnsupportedChain:      "Swap chain is unsupported",
	SwapQuoteUnknownPool:           "Swap pool is unknown",
	SwapQuoteChainMismatch:         "Swap chain does not match the selected records",
	SwapQuoteInvalidPoolState:      "Swap pool state is invalid",
	SwapQuoteUnknownToken:          "Swap token is unknown",
	SwapQuoteTokenNotActive:        "Swap token is not active",
	SwapQuoteUnsupportedStandard:   "Swap token standard is unsupported",
	SwapQuotePoolTokenMismatch:     "Swap pool tokens do not match the request",
	SwapQuoteUnsupportedAdapter:    "Swap adapter is unsupported",
	SwapQuoteUnsupportedToken:      "Swap token is unsupported for the selected pool",
	SwapQuoteProgramMismatch:       "Swap program does not match the selected records",
	SwapQuoteStateStale:            "Swap pool state is stale",
	SwapQuoteInsufficientLiquidity: "Swap pool liquidity is insufficient",
	SwapQuoteArithmetic:            "Swap arithmetic overflowed or produced an invalid result",
}

// swapQuoteAdvice says what to pass instead. Only the text of an error has it.
var swapQuoteAdvice = map[SwapQuoteErrorCode]string{
	SwapQuoteUnsupportedChain:    "; quotes work on Ethereum and Avalanche C-Chain",
	SwapQuoteUnsupportedStandard: "; pass WETH for ETH, and WAVAX for AVAX",
}

// Each field of a request has an error of its own. Error finds the name of the field with the
// address of the error, because SwapQuoteError has only a code, and programs can compare it.
var (
	swapFields = make(map[*SwapQuoteError]string)

	errSwapChainID     = swapFieldError("ChainID")
	errSwapPool        = swapFieldError("PoolDefinitionID")
	errSwapInputToken  = swapFieldError("InputTokenDeploymentID")
	errSwapOutputToken = swapFieldError("OutputTokenDeploymentID")
	errSwapAmountIn    = swapFieldError("AmountIn")
	errSwapBlockAge    = swapFieldError("Freshness.MaxBlockAgeSeconds")
	errSwapBlockLag    = swapFieldError("Freshness.MaxBlockLag")
	errSwapClockSkew   = swapFieldError("Freshness.MaxClockSkewSeconds")
)

func swapFieldError(field string) error {
	err := &SwapQuoteError{Code: SwapQuoteInvalidArgument}
	swapFields[err] = field
	return err
}

// SwapQuoteError is a deterministic local error produced by quote validation.
type SwapQuoteError struct {
	Code SwapQuoteErrorCode
}

// Error returns the message of the code, and names the field that is wrong or what to pass
// instead.
func (e *SwapQuoteError) Error() string {
	if e == nil {
		return "erpc: swap quote failed"
	}
	message, ok := swapQuoteMessages[e.Code]
	if !ok {
		return "Swap quote failed"
	}
	if field, ok := swapFields[e]; ok {
		return message + ": " + field
	}
	return message + swapQuoteAdvice[e.Code]
}

// SwapQuoteErrorMessage returns the fixed safe message for a quote code.
func SwapQuoteErrorMessage(code SwapQuoteErrorCode) string {
	return swapQuoteMessages[code]
}

// SwapExecutionErrorCode is a stable local validation code for unsigned swap
// preparation and RPC simulation. Existing quote, transport, timeout,
// cancellation, and non-revert JSON-RPC errors retain their native behavior.
type SwapExecutionErrorCode string

const (
	SwapExecutionInvalidArgument       SwapExecutionErrorCode = "SWAP_EXECUTION_INVALID_ARGUMENT"
	SwapExecutionUnsupported           SwapExecutionErrorCode = "SWAP_UNSUPPORTED_EXECUTION"
	SwapExecutionProgramMismatch       SwapExecutionErrorCode = "SWAP_PROGRAM_MISMATCH"
	SwapExecutionInsufficientAllowance SwapExecutionErrorCode = "SWAP_INSUFFICIENT_ALLOWANCE"
	SwapExecutionSimulationReverted    SwapExecutionErrorCode = "SWAP_SIMULATION_REVERTED"
	SwapExecutionInvalidSimulation     SwapExecutionErrorCode = "SWAP_INVALID_SIMULATION"
	SwapExecutionUnsupportedExecution  SwapExecutionErrorCode = SwapExecutionUnsupported

	// The prefixed spellings are convenient when code shares identifiers with
	// the other SDK languages or a wire-level error map.
	SWAP_EXECUTION_INVALID_ARGUMENT = SwapExecutionInvalidArgument
	SWAP_UNSUPPORTED_EXECUTION      = SwapExecutionUnsupported
	SWAP_EXECUTION_PROGRAM_MISMATCH = SwapExecutionProgramMismatch
	SWAP_INSUFFICIENT_ALLOWANCE     = SwapExecutionInsufficientAllowance
	SWAP_SIMULATION_REVERTED        = SwapExecutionSimulationReverted
	SWAP_INVALID_SIMULATION         = SwapExecutionInvalidSimulation
)

var swapExecutionMessages = map[SwapExecutionErrorCode]string{
	SwapExecutionInvalidArgument:       "Swap execution request is invalid",
	SwapExecutionUnsupported:           "Swap execution is unsupported for the selected records",
	SwapExecutionProgramMismatch:       "Swap program does not match the selected records",
	SwapExecutionInsufficientAllowance: "Swap allowance is insufficient",
	SwapExecutionSimulationReverted:    "Swap simulation reverted",
	SwapExecutionInvalidSimulation:     "Swap simulation result is invalid",
}

// SwapExecutionError is a deterministic local error produced by execution
// preflight or simulation validation. Quote-domain errors are returned as the
// existing *SwapQuoteError so callers retain their source-compatible type.
type SwapExecutionError struct {
	Code SwapExecutionErrorCode
}

// Error returns the fixed message of the code.
func (e *SwapExecutionError) Error() string {
	if e == nil {
		return "erpc: swap execution failed"
	}
	if message, ok := swapExecutionMessages[e.Code]; ok {
		return message
	}
	return "Swap execution failed"
}

// SwapExecutionErrorMessage returns the fixed safe message for an execution
// code.
func SwapExecutionErrorMessage(code SwapExecutionErrorCode) string {
	return swapExecutionMessages[code]
}

func swapDomainError(code SwapQuoteErrorCode) error {
	return &SwapQuoteError{Code: code}
}

func executionDomainError(code SwapExecutionErrorCode) error {
	return &SwapExecutionError{Code: code}
}
