package erpc

// Simulation of a prepared exact-input swap.

import (
	"context"
	"errors"
	"math/big"
	"strings"
)

// SimulateExactInputSwap prepares and simulates an unsigned ERC20-to-ERC20
// router call through the configured chain RPC. A successful result means the
// final RPC call returned valid ABI amounts; it does not sign or send a
// transaction and does not imply wallet balance beyond the allowance check.
func (s *SwapClient) SimulateExactInputSwap(ctx context.Context, request PrepareExactInputSwapRequest) (ExactInputSwapSimulation, error) {
	execution, err := normalizeExecutionRequest(request, s.currentClockSeconds)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	capability, err := executionCapabilityFor(execution)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	transport, err := s.executionTransportFor(execution.normalized)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	prepared, err := s.prepareExecutionContext(ctx, execution, capability, transport)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}

	selector := map[string]any{"blockHash": prepared.state.initial.hash, "requireCanonical": true}
	allowanceData := erc20AllowanceSelector
	ownerWord, ok := encodeSwapAddressArgument(execution.sender)
	if !ok {
		return ExactInputSwapSimulation{}, executionDomainError(SwapExecutionInvalidArgument)
	}
	spenderWord, ok := encodeSwapAddressArgument(capability.RouterAddress)
	if !ok {
		return ExactInputSwapSimulation{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	allowanceData += ownerWord + spenderWord
	allowanceRaw, err := s.rpcRaw(ctx, transport, "eth_call", []any{
		map[string]string{"to": prepared.preparation.allowanceTokenAddress(), "data": allowanceData},
		selector,
	})
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	currentAllowance, err := parseExecutionUintWord(allowanceRaw, SwapExecutionInsufficientAllowance)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	if currentAllowance.Cmp(execution.normalized.amountIn) < 0 {
		return ExactInputSwapSimulation{}, executionDomainError(SwapExecutionInsufficientAllowance)
	}

	simulationRaw, err := s.rpcRaw(ctx, transport, "eth_call", []any{
		map[string]string{
			"from":  prepared.preparation.Transaction.From,
			"to":    prepared.preparation.Transaction.To,
			"data":  prepared.preparation.Transaction.Data,
			"value": "0x0",
		},
		selector,
	})
	if err != nil {
		if isRecognizedExecutionRevert(err) {
			return ExactInputSwapSimulation{}, executionDomainError(SwapExecutionSimulationReverted)
		}
		return ExactInputSwapSimulation{}, err
	}

	latestRaw, err := s.rpcRaw(ctx, transport, "eth_getBlockByNumber", []any{"latest", false})
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	latest, err := parseSwapHeader(latestRaw)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	if err := s.assertFreshness(evmSwapState{initial: prepared.state.initial, latestAfterReads: latest}, execution.normalized.freshness); err != nil {
		return ExactInputSwapSimulation{}, err
	}

	amounts, err := parseExecutionUintArrayOfTwo(simulationRaw)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	quoteAmountOut, err := parseSwapDecimalQuantity(&prepared.quote.AmountOut, SwapQuoteArithmetic)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	minimumAmountOut, err := parseSwapDecimalQuantity(&prepared.preparation.MinimumAmountOut, SwapQuoteArithmetic)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	if amounts[0].Cmp(execution.normalized.amountIn) != 0 || amounts[1].Cmp(quoteAmountOut) != 0 || amounts[1].Cmp(minimumAmountOut) < 0 {
		return ExactInputSwapSimulation{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	if err := assertExecutionDeadline(execution, prepared.state.initial.timestamp, big.NewInt(s.currentClockSeconds())); err != nil {
		return ExactInputSwapSimulation{}, err
	}
	return ExactInputSwapSimulation{
		SimulationKind:   "evm-call",
		Preparation:      prepared.preparation,
		Snapshot:         prepared.quote.Snapshot,
		CurrentAllowance: currentAllowance.String(),
		Amounts:          []string{amounts[0].String(), amounts[1].String()},
		AmountOut:        amounts[1].String(),
	}, nil
}

// allowanceTokenAddress returns the input token address already captured in a
// preparation. Keeping this small helper beside the execution code avoids
// reconstructing a caller request after the first RPC.
func (p ExactInputSwapPreparation) allowanceTokenAddress() string {
	return p.Allowance.TokenAddress
}

func isRecognizedExecutionRevert(err error) bool {
	var rpcErr *Error
	if !errors.As(err, &rpcErr) || rpcErr.Kind != ErrorRPC {
		return false
	}
	if rpcErr.Code != 3 && rpcErr.Code != -32000 && rpcErr.Code != -32015 && rpcErr.Code != -32603 {
		return false
	}
	message := strings.ToLower(rpcErr.Message)
	return strings.Contains(message, "execution reverted") || strings.Contains(message, "transaction reverted") || strings.Contains(message, "vm execution error") || message == "revert" || message == "reverted" || strings.HasPrefix(message, "revert ") || strings.HasPrefix(message, "revert:") || strings.HasPrefix(message, "reverted ") || strings.HasPrefix(message, "reverted:")
}
