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
	prepared, err := s.prepareExecutionContext(ctx, request)
	return prepared.preparation, err
}

func (s *SwapClient) prepareExecutionContext(ctx context.Context, request PrepareExactInputSwapRequest) (preparedExecutionContext, error) {
	execution, err := normalizeExecutionRequest(request, s.currentClockSeconds)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	capability, err := executionCapabilityFor(execution)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	transport, ok := s.transportFor(execution.normalized.chainID)
	if !ok {
		return preparedExecutionContext{}, executionDomainError(SwapExecutionUnsupported)
	}
	quote, err := s.readQuote(ctx, transport, execution.normalized)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	if execution.deadlineValue.Cmp(quote.block.timestamp) <= 0 {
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
	invalid := executionDomainError(SwapExecutionInvalidSimulation)
	selector := quote.block.selector()
	routerCodeRaw, err := s.rpcRaw(ctx, transport, "eth_getCode", []any{capability.RouterAddress, selector})
	if err != nil {
		return preparedExecutionContext{}, err
	}
	routerCode, err := parseSwapHexBytes(routerCodeRaw, 0, invalid)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	if len(routerCode) <= 2 {
		return preparedExecutionContext{}, invalid
	}
	for _, expected := range []struct{ data, address string }{
		{routerFactorySelector, capability.FactoryAddress},
		{capability.WrappedNativeFunctionSelector, capability.WrappedNativeTokenAddress},
	} {
		raw, err := s.callContract(ctx, transport, capability.RouterAddress, expected.data, selector)
		if err != nil {
			return preparedExecutionContext{}, err
		}
		address, err := parseSwapAddressWord(raw, invalid)
		if err != nil {
			return preparedExecutionContext{}, err
		}
		if address != expected.address {
			return preparedExecutionContext{}, executionDomainError(SwapExecutionProgramMismatch)
		}
	}
	amountsOutRaw, err := s.callContract(ctx, transport, capability.RouterAddress, executionGetAmountsOutData(execution.normalized.amountIn, inputAddress, outputAddress), selector)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	amountsOut, err := parseSwapAmounts(amountsOutRaw)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	if amountsOut[0].Cmp(execution.normalized.amountIn) != 0 || amountsOut[1].Cmp(quote.amountOut) != 0 {
		return preparedExecutionContext{}, invalid
	}
	if err := s.assertStillFresh(ctx, transport, quote.block, execution.normalized.freshness); err != nil {
		return preparedExecutionContext{}, err
	}
	preparation, err := buildExecutionPreparation(execution, capability, quote, inputAddress, outputAddress)
	if err != nil {
		return preparedExecutionContext{}, err
	}
	if err := assertExecutionDeadline(execution, quote.block.timestamp, big.NewInt(s.currentClockSeconds())); err != nil {
		return preparedExecutionContext{}, err
	}
	return preparedExecutionContext{normalized: execution, capability: capability, transport: transport, quote: quote, preparation: preparation}, nil
}

func executionTokenAddress(token TokenDeployment) (string, error) {
	if token.Address == nil || !isValidEVMAddress(*token.Address) {
		return "", executionDomainError(SwapExecutionInvalidSimulation)
	}
	return strings.ToLower(*token.Address), nil
}

func buildExecutionPreparation(execution normalizedExecutionRequest, capability swapExecutionCapability, quote swapQuoteAt, inputAddress, outputAddress string) (ExactInputSwapPreparation, error) {
	factor := new(big.Int).SetUint64(10000 - execution.slippageBps)
	product := new(big.Int).Mul(quote.amountOut, factor)
	if !fitsSwapUint256(product) {
		return ExactInputSwapPreparation{}, swapDomainError(SwapQuoteArithmetic)
	}
	minimumAmountOut := new(big.Int).Quo(product, big.NewInt(10000))
	if minimumAmountOut.Sign() <= 0 {
		return ExactInputSwapPreparation{}, executionDomainError(SwapExecutionInvalidArgument)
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
		Quote:                     quote.result,
		MinimumAmountOut:          minimumAmountOut.String(),
		SlippageBps:               execution.slippageBps,
		Deadline:                  execution.deadline,
		Recipient:                 execution.recipient,
		Path:                      path,
		Transaction: EvmUnsignedTransaction{
			Kind:    "evm-unsigned-transaction",
			ChainID: quote.result.ChainID,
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
			RequiredAmount:    quote.result.AmountIn,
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
