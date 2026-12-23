package erpc

// The unsigned transaction for an exact-input swap.

import (
	"context"
	"math/big"
	"strings"
)

// PrepareExactInputSwap prepares unsigned ERC20-to-ERC20 router calldata from
// a fresh quote and the configured chain RPC. It never signs, broadcasts, or
// changes allowance state.
func (s *SwapClient) PrepareExactInputSwap(ctx context.Context, request PrepareExactInputSwapRequest) (ExactInputSwapPreparation, error) {
	execution, err := normalizeExecutionRequest(request, s.currentClockSeconds)
	if err != nil {
		return ExactInputSwapPreparation{}, err
	}
	capability, err := executionCapabilityFor(execution)
	if err != nil {
		return ExactInputSwapPreparation{}, err
	}
	transport, err := s.executionTransportFor(execution.normalized)
	if err != nil {
		return ExactInputSwapPreparation{}, err
	}
	prepared, err := s.prepareExecutionContext(ctx, execution, capability, transport)
	if err != nil {
		return ExactInputSwapPreparation{}, err
	}
	return prepared.preparation, nil
}

func (s *SwapClient) prepareExecutionContext(ctx context.Context, execution normalizedExecutionRequest, capability swapExecutionCapability, transport *httpRPCTransport) (preparedExecutionContext, error) {
	state, err := s.readEVMState(ctx, transport, execution.normalized)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	if err := s.assertFreshness(state, execution.normalized.freshness); err != nil {
		return preparedExecutionContext{}, err
	}
	amountOut, feeNumerator, feeDenominator, err := calculateSwapQuote(execution.normalized, state)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	quote := ExactInputQuoteResult{
		QuoteKind:               "exact-input",
		ChainID:                 execution.normalized.chainID,
		PoolDefinitionID:        execution.normalized.poolDefinitionID,
		DexDeploymentID:         execution.normalized.pool.DexDeploymentID,
		AdapterKind:             execution.normalized.pool.Adapter.Kind,
		InputTokenDeploymentID:  execution.normalized.inputTokenDeploymentID,
		OutputTokenDeploymentID: execution.normalized.outputTokenDeploymentID,
		AmountIn:                execution.normalized.amountIn.String(),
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
	}
	if execution.deadlineValue.Cmp(state.initial.timestamp) <= 0 {
		return preparedExecutionContext{}, executionDomainError(SwapExecutionInvalidArgument)
	}
	inputAddress, err := executionTokenAddress(execution.normalized.input)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	outputAddress, err := executionTokenAddress(execution.normalized.output)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	selector := map[string]any{"blockHash": state.initial.hash, "requireCanonical": true}
	routerCodeRaw, err := s.rpcRaw(ctx, transport, "eth_getCode", []any{capability.RouterAddress, selector})
	if err != nil {
		return preparedExecutionContext{}, err
	}
	routerCode, err := parseExecutionHexBytes(routerCodeRaw, 0, SwapExecutionInvalidSimulation)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	if len(routerCode) <= 2 {
		return preparedExecutionContext{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	routerFactoryRaw, err := s.rpcRaw(ctx, transport, "eth_call", []any{map[string]string{"to": capability.RouterAddress, "data": routerFactorySelector}, selector})
	if err != nil {
		return preparedExecutionContext{}, err
	}
	routerFactory, err := parseExecutionAddressWord(routerFactoryRaw, SwapExecutionInvalidSimulation)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	if routerFactory != capability.FactoryAddress {
		return preparedExecutionContext{}, executionDomainError(SwapExecutionProgramMismatch)
	}
	wrappedNativeRaw, err := s.rpcRaw(ctx, transport, "eth_call", []any{map[string]string{"to": capability.RouterAddress, "data": capability.WrappedNativeFunctionSelector}, selector})
	if err != nil {
		return preparedExecutionContext{}, err
	}
	wrappedNative, err := parseExecutionAddressWord(wrappedNativeRaw, SwapExecutionInvalidSimulation)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	if wrappedNative != capability.WrappedNativeTokenAddress {
		return preparedExecutionContext{}, executionDomainError(SwapExecutionProgramMismatch)
	}
	amountsOutRaw, err := s.rpcRaw(ctx, transport, "eth_call", []any{map[string]string{"to": capability.RouterAddress, "data": executionGetAmountsOutData(execution.normalized.amountIn, inputAddress, outputAddress)}, selector})
	if err != nil {
		return preparedExecutionContext{}, err
	}
	amountsOut, err := parseExecutionUintArrayOfTwo(amountsOutRaw)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	quoteAmountOut, err := parseSwapDecimalQuantity(&quote.AmountOut, SwapQuoteArithmetic)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	if amountsOut[0].Cmp(execution.normalized.amountIn) != 0 || amountsOut[1].Cmp(quoteAmountOut) != 0 {
		return preparedExecutionContext{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	latestRaw, err := s.rpcRaw(ctx, transport, "eth_getBlockByNumber", []any{"latest", false})
	if err != nil {
		return preparedExecutionContext{}, err
	}
	latest, err := parseSwapHeader(latestRaw)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	if err := s.assertFreshness(evmSwapState{initial: state.initial, latestAfterReads: latest}, execution.normalized.freshness); err != nil {
		return preparedExecutionContext{}, err
	}
	preparation, err := buildExecutionPreparation(execution, capability, quote)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	if err := assertExecutionDeadline(execution, state.initial.timestamp, big.NewInt(s.currentClockSeconds())); err != nil {
		return preparedExecutionContext{}, err
	}
	return preparedExecutionContext{normalized: execution, capability: capability, transport: transport, state: state, quote: quote, preparation: preparation}, nil
}

func executionTokenAddress(token TokenDeployment) (string, error) {
	if token.Address == nil || !evmAddressPattern.MatchString(*token.Address) {
		return "", executionDomainError(SwapExecutionInvalidSimulation)
	}
	return strings.ToLower(*token.Address), nil
}

func buildExecutionPreparation(execution normalizedExecutionRequest, capability swapExecutionCapability, quote ExactInputQuoteResult) (ExactInputSwapPreparation, error) {
	quoteAmountOut, err := parseSwapDecimalQuantity(&quote.AmountOut, SwapQuoteArithmetic)
	if err != nil {
		return ExactInputSwapPreparation{}, err
	}
	factor := new(big.Int).SetUint64(10000 - execution.slippageBps)
	product := new(big.Int).Mul(quoteAmountOut, factor)
	if !fitsSwapUint256(product) {
		return ExactInputSwapPreparation{}, swapDomainError(SwapQuoteArithmetic)
	}
	minimumAmountOut := new(big.Int).Quo(product, big.NewInt(10000))
	if minimumAmountOut.Sign() <= 0 {
		return ExactInputSwapPreparation{}, executionDomainError(SwapExecutionInvalidArgument)
	}
	inputAddress, err := executionTokenAddress(execution.normalized.input)
	if err != nil {
		return ExactInputSwapPreparation{}, err
	}
	outputAddress, err := executionTokenAddress(execution.normalized.output)
	if err != nil {
		return ExactInputSwapPreparation{}, err
	}
	data, ok := executionSwapData(execution.normalized.amountIn, minimumAmountOut, inputAddress, outputAddress, execution.recipient, execution.deadlineValue)
	if !ok {
		return ExactInputSwapPreparation{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	path := []ExactInputSwapPathEntry{
		{TokenDeploymentID: execution.normalized.input.DeploymentID, Address: inputAddress, Standard: "erc20", RepresentationKind: execution.normalized.input.RepresentationKind},
		{TokenDeploymentID: execution.normalized.output.DeploymentID, Address: outputAddress, Standard: "erc20", RepresentationKind: execution.normalized.output.RepresentationKind},
	}
	return ExactInputSwapPreparation{
		PreparationKind:           "evm-router-v2-exact-input",
		ExecutionCapabilityID:     capability.SwapExecutionCapabilityID,
		ExecutionCapabilityDigest: swapExecutionCapabilitiesContentDigest,
		Quote:                     quote,
		MinimumAmountOut:          minimumAmountOut.String(),
		SlippageBps:               execution.slippageBps,
		Deadline:                  execution.deadline,
		Recipient:                 execution.recipient,
		Path:                      path,
		Transaction: EvmUnsignedTransaction{
			Kind:    "evm-unsigned-transaction",
			ChainID: quote.ChainID,
			From:    execution.sender,
			To:      capability.RouterAddress,
			Data:    data,
			Value:   "0",
		},
		Allowance: SwapAllowance{
			TokenDeploymentID: execution.normalized.input.DeploymentID,
			TokenAddress:      inputAddress,
			Owner:             execution.sender,
			Spender:           capability.RouterAddress,
			RequiredAmount:    quote.AmountIn,
		},
	}, nil
}

func encodeExecutionUint256Word(value *big.Int) (string, bool) {
	if !fitsSwapUint256(value) {
		return "", false
	}
	digits := strings.ToLower(value.Text(16))
	if len(digits) > 64 {
		return "", false
	}
	return strings.Repeat("0", 64-len(digits)) + digits, true
}

func executionGetAmountsOutData(amountIn *big.Int, inputAddress, outputAddress string) string {
	amountWord, _ := encodeExecutionUint256Word(amountIn)
	offsetWord, _ := encodeExecutionUint256Word(big.NewInt(0x40))
	lengthWord, _ := encodeExecutionUint256Word(big.NewInt(2))
	inputWord, _ := encodeSwapAddressArgument(inputAddress)
	outputWord, _ := encodeSwapAddressArgument(outputAddress)
	return routerGetAmountsOutSelector + amountWord + offsetWord + lengthWord + inputWord + outputWord
}

func executionSwapData(amountIn, minimumAmountOut *big.Int, inputAddress, outputAddress, recipient string, deadline *big.Int) (string, bool) {
	amountWord, ok := encodeExecutionUint256Word(amountIn)
	if !ok {
		return "", false
	}
	minimumWord, ok := encodeExecutionUint256Word(minimumAmountOut)
	if !ok {
		return "", false
	}
	offsetWord, ok := encodeExecutionUint256Word(big.NewInt(0xa0))
	if !ok {
		return "", false
	}
	recipientWord, ok := encodeSwapAddressArgument(recipient)
	if !ok {
		return "", false
	}
	deadlineWord, ok := encodeExecutionUint256Word(deadline)
	if !ok {
		return "", false
	}
	lengthWord, ok := encodeExecutionUint256Word(big.NewInt(2))
	if !ok {
		return "", false
	}
	inputWord, ok := encodeSwapAddressArgument(inputAddress)
	if !ok {
		return "", false
	}
	outputWord, ok := encodeSwapAddressArgument(outputAddress)
	if !ok {
		return "", false
	}
	return swapExecutionFunctionSelector + amountWord + minimumWord + offsetWord + recipientWord + deadlineWord + lengthWord + inputWord + outputWord, true
}

func assertExecutionDeadline(execution normalizedExecutionRequest, quoteTimestamp, completionClock *big.Int) error {
	if execution.deadlineValue.Cmp(quoteTimestamp) <= 0 || execution.deadlineValue.Cmp(completionClock) <= 0 {
		return executionDomainError(SwapExecutionInvalidArgument)
	}
	return nil
}
