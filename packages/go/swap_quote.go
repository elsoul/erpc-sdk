package erpc

// Exact-input swap quotes.

import (
	"context"
	"math/big"
	"strings"
)

// QuoteExactInput reads one consistent EVM pool snapshot and calculates an
// exact-input quote. Quotes work on Ethereum and Avalanche C-Chain. Context
// cancellation and upstream RPC errors are returned unchanged from the
// configured transport.
func (s *SwapClient) QuoteExactInput(ctx context.Context, request ExactInputQuoteRequest) (ExactInputQuoteResult, error) {
	normalized, err := normalizeSwapRequest(request)
	if err != nil {
		return ExactInputQuoteResult{}, err
	}
	transport, ok := s.transportFor(normalized.chainID)
	if !ok {
		return ExactInputQuoteResult{}, swapDomainError(SwapQuoteUnsupportedAdapter)
	}
	quote, err := s.readQuote(ctx, transport, normalized)
	return quote.result, err
}

// readQuote reads the pool at the latest block and quotes the request there.
func (s *SwapClient) readQuote(ctx context.Context, transport *httpRPCTransport, normalized normalizedSwapRequest) (swapQuoteAt, error) {
	state, err := s.readEVMState(ctx, transport, normalized)
	if err != nil {
		return swapQuoteAt{}, err
	}
	if err := s.assertFreshness(state, normalized.freshness); err != nil {
		return swapQuoteAt{}, err
	}
	amountOut, feeNumerator, feeDenominator, err := calculateSwapQuote(normalized, state)
	if err != nil {
		return swapQuoteAt{}, err
	}
	return swapQuoteAt{block: state.initial, amountOut: amountOut, result: ExactInputQuoteResult{
		QuoteKind:               "exact-input",
		ChainID:                 normalized.chainID,
		PoolDefinitionID:        normalized.poolDefinitionID,
		DexDeploymentID:         normalized.pool.DexDeploymentID,
		AdapterKind:             normalized.pool.Adapter.Kind,
		InputTokenDeploymentID:  normalized.inputTokenDeploymentID,
		OutputTokenDeploymentID: normalized.outputTokenDeploymentID,
		AmountIn:                normalized.amountIn.String(),
		AmountOut:               amountOut.String(),
		Fee: QuoteFee{
			Numerator:   feeNumerator.String(),
			Denominator: feeDenominator.String(),
		},
		Snapshot: EvmBlockSnapshot{
			Kind:           "evm-block",
			BlockNumber:    state.initial.number.String(),
			BlockHash:      state.initial.hash,
			BlockTimestamp: state.initial.timestamp.String(),
		},
		TokenCatalogDigest: TOKEN_CATALOG_CONTENT_DIGEST,
		DexCatalogDigest:   DexCatalogContentDigest,
	}}, nil
}

func calculateSwapQuote(normalized normalizedSwapRequest, state evmSwapState) (*big.Int, *big.Int, *big.Int, error) {
	feeNumerator, err := parseSwapDecimalQuantity(normalized.pool.Adapter.FeeNumerator, SwapQuoteArithmetic)
	if err != nil {
		return nil, nil, nil, err
	}
	feeDenominator, err := parseSwapDecimalQuantity(normalized.pool.Adapter.FeeDenominator, SwapQuoteArithmetic)
	if err != nil {
		return nil, nil, nil, err
	}
	if feeDenominator.Cmp(feeNumerator) <= 0 {
		return nil, nil, nil, swapDomainError(SwapQuoteArithmetic)
	}
	if normalized.input.Address == nil || normalized.pool.Token0DeploymentID == "" {
		return nil, nil, nil, swapDomainError(SwapQuoteInvalidPoolState)
	}
	token0, ok := TokenDeploymentByID(normalized.pool.Token0DeploymentID)
	if !ok || token0.Address == nil {
		return nil, nil, nil, swapDomainError(SwapQuoteInvalidPoolState)
	}
	inputIsToken0 := strings.EqualFold(*normalized.input.Address, *token0.Address)
	reserveIn, reserveOut := state.reserves.reserve1, state.reserves.reserve0
	if inputIsToken0 {
		reserveIn, reserveOut = state.reserves.reserve0, state.reserves.reserve1
	}
	if reserveIn.Sign() <= 0 || reserveOut.Sign() <= 0 {
		return nil, nil, nil, swapDomainError(SwapQuoteInsufficientLiquidity)
	}
	feeDelta := new(big.Int).Sub(feeDenominator, feeNumerator)
	adjusted := new(big.Int).Mul(normalized.amountIn, feeDelta)
	if !fitsSwapUint256(adjusted) {
		return nil, nil, nil, swapDomainError(SwapQuoteArithmetic)
	}
	reserveTimesFee := new(big.Int).Mul(reserveIn, feeDenominator)
	if !fitsSwapUint256(reserveTimesFee) {
		return nil, nil, nil, swapDomainError(SwapQuoteArithmetic)
	}
	denominator := new(big.Int).Add(reserveTimesFee, adjusted)
	if !fitsSwapUint256(denominator) || denominator.Sign() <= 0 {
		return nil, nil, nil, swapDomainError(SwapQuoteArithmetic)
	}
	numerator := new(big.Int).Mul(adjusted, reserveOut)
	if !fitsSwapUint256(numerator) {
		return nil, nil, nil, swapDomainError(SwapQuoteArithmetic)
	}
	amountOut := new(big.Int).Quo(numerator, denominator)
	if !fitsSwapUint256(amountOut) {
		return nil, nil, nil, swapDomainError(SwapQuoteArithmetic)
	}
	if amountOut.Sign() <= 0 || amountOut.Cmp(reserveOut) > 0 {
		return nil, nil, nil, swapDomainError(SwapQuoteInsufficientLiquidity)
	}
	return amountOut, feeNumerator, feeDenominator, nil
}
