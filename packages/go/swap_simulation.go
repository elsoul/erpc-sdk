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
	prepared, err := s.prepareExecutionContext(ctx, request)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	execution, transport, block := prepared.normalized, prepared.transport, prepared.quote.block

	ownerWord, ok := encodeSwapAddressArgument(execution.sender)
	if !ok {
		return ExactInputSwapSimulation{}, executionDomainError(SwapExecutionInvalidArgument)
	}
	spenderWord, ok := encodeSwapAddressArgument(prepared.capability.RouterAddress)
	if !ok {
		return ExactInputSwapSimulation{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	allowanceRaw, err := s.callContract(ctx, transport, prepared.preparation.Allowance.TokenAddress, erc20AllowanceSelector+ownerWord+spenderWord, block.selector())
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	insufficient := executionDomainError(SwapExecutionInsufficientAllowance)
	allowance, err := parseSwapWords(allowanceRaw, insufficient, uint256Max)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	if allowance[0].Cmp(execution.normalized.amountIn) < 0 {
		return ExactInputSwapSimulation{}, insufficient
	}

	simulationRaw, err := s.rpcRaw(ctx, transport, "eth_call", []any{
		map[string]string{
			"from":  prepared.preparation.Transaction.From,
			"to":    prepared.preparation.Transaction.To,
			"data":  prepared.preparation.Transaction.Data,
			"value": "0x0",
		},
		block.selector(),
	})
	if err != nil {
		if isRecognizedExecutionRevert(err) {
			return ExactInputSwapSimulation{}, executionDomainError(SwapExecutionSimulationReverted)
		}
		return ExactInputSwapSimulation{}, err
	}

	if err := s.assertStillFresh(ctx, transport, block, execution.normalized.freshness); err != nil {
		return ExactInputSwapSimulation{}, err
	}

	amounts, err := parseSwapAmounts(simulationRaw)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	minimumAmountOut, err := parseSwapDecimalQuantity(&prepared.preparation.MinimumAmountOut, SwapQuoteArithmetic)
	if err != nil {
		return ExactInputSwapSimulation{}, err
	}
	if amounts[0].Cmp(execution.normalized.amountIn) != 0 || amounts[1].Cmp(prepared.quote.amountOut) != 0 || amounts[1].Cmp(minimumAmountOut) < 0 {
		return ExactInputSwapSimulation{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	if err := assertExecutionDeadline(execution, block.timestamp, big.NewInt(s.currentClockSeconds())); err != nil {
		return ExactInputSwapSimulation{}, err
	}
	return ExactInputSwapSimulation{
		SimulationKind:   "evm-call",
		Preparation:      prepared.preparation,
		Snapshot:         prepared.quote.result.Snapshot,
		CurrentAllowance: allowance[0].String(),
		Amounts:          []string{amounts[0].String(), amounts[1].String()},
		AmountOut:        amounts[1].String(),
	}, nil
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
