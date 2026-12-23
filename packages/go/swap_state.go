package erpc

// The pool state behind a swap, read at one block, and its freshness checks.

import (
	"context"
	"math/big"
	"time"
)

func (s *SwapClient) readEVMState(ctx context.Context, transport *httpRPCTransport, normalized normalizedSwapRequest) (evmSwapState, error) {
	chainRaw, err := s.rpcRaw(ctx, transport, "eth_chainId", []any{})
	if err != nil {
		return evmSwapState{}, err
	}
	if err := assertSwapChainID(chainRaw, normalized.chainID); err != nil {
		return evmSwapState{}, err
	}
	initialRaw, err := s.rpcRaw(ctx, transport, "eth_getBlockByNumber", []any{"latest", false})
	if err != nil {
		return evmSwapState{}, err
	}
	initial, err := parseSwapHeader(initialRaw)
	if err != nil {
		return evmSwapState{}, err
	}
	selector := map[string]any{"blockHash": initial.hash, "requireCanonical": true}
	factoryCodeRaw, err := s.rpcRaw(ctx, transport, "eth_getCode", []any{normalized.dex.ProgramAddress, selector})
	if err != nil {
		return evmSwapState{}, err
	}
	poolCodeRaw, err := s.rpcRaw(ctx, transport, "eth_getCode", []any{normalized.pool.Address, selector})
	if err != nil {
		return evmSwapState{}, err
	}
	token0, ok := TokenDeploymentByID(normalized.pool.Token0DeploymentID)
	if !ok || token0.Address == nil {
		return evmSwapState{}, swapDomainError(SwapQuoteInvalidPoolState)
	}
	token1, ok := TokenDeploymentByID(normalized.pool.Token1DeploymentID)
	if !ok || token1.Address == nil {
		return evmSwapState{}, swapDomainError(SwapQuoteInvalidPoolState)
	}
	pairData, ok := encodeSwapAddressArgument(*token0.Address)
	if !ok {
		return evmSwapState{}, swapDomainError(SwapQuoteInvalidPoolState)
	}
	second, ok := encodeSwapAddressArgument(*token1.Address)
	if !ok {
		return evmSwapState{}, swapDomainError(SwapQuoteInvalidPoolState)
	}
	pairData = factoryGetPairSelector + pairData + second
	factoryPairRaw, err := s.rpcRaw(ctx, transport, "eth_call", []any{map[string]string{"to": normalized.dex.ProgramAddress, "data": pairData}, selector})
	if err != nil {
		return evmSwapState{}, err
	}
	pairFactoryRaw, err := s.rpcRaw(ctx, transport, "eth_call", []any{map[string]string{"to": normalized.pool.Address, "data": pairFactorySelector}, selector})
	if err != nil {
		return evmSwapState{}, err
	}
	pairToken0Raw, err := s.rpcRaw(ctx, transport, "eth_call", []any{map[string]string{"to": normalized.pool.Address, "data": pairToken0Selector}, selector})
	if err != nil {
		return evmSwapState{}, err
	}
	pairToken1Raw, err := s.rpcRaw(ctx, transport, "eth_call", []any{map[string]string{"to": normalized.pool.Address, "data": pairToken1Selector}, selector})
	if err != nil {
		return evmSwapState{}, err
	}
	reservesRaw, err := s.rpcRaw(ctx, transport, "eth_call", []any{map[string]string{"to": normalized.pool.Address, "data": pairGetReservesSelector}, selector})
	if err != nil {
		return evmSwapState{}, err
	}
	latestRaw, err := s.rpcRaw(ctx, transport, "eth_getBlockByNumber", []any{"latest", false})
	if err != nil {
		return evmSwapState{}, err
	}
	latest, err := parseSwapHeader(latestRaw)
	if err != nil {
		return evmSwapState{}, err
	}
	rereadRaw, err := s.rpcRaw(ctx, transport, "eth_getBlockByNumber", []any{"0x" + initial.number.Text(16), false})
	if err != nil {
		return evmSwapState{}, err
	}
	reread, err := parseSwapHeader(rereadRaw)
	if err != nil {
		return evmSwapState{}, err
	}
	if reread.number.Cmp(initial.number) != 0 || reread.hash != initial.hash || reread.timestamp.Cmp(initial.timestamp) != 0 {
		return evmSwapState{}, swapDomainError(SwapQuoteStateStale)
	}
	// Freshness and reorg checks run before any buffered ABI response is
	// decoded, so stale state wins over malformed code/data.
	state := evmSwapState{initial: initial, latestAfterReads: latest}
	if err := s.assertFreshness(state, normalized.freshness); err != nil {
		return evmSwapState{}, err
	}
	factoryCode, err := parseSwapHexBytes(factoryCodeRaw, 0, SwapQuoteInvalidPoolState)
	if err != nil {
		return evmSwapState{}, err
	}
	if len(factoryCode) <= 2 {
		return evmSwapState{}, swapDomainError(SwapQuoteProgramMismatch)
	}
	poolCode, err := parseSwapHexBytes(poolCodeRaw, 0, SwapQuoteInvalidPoolState)
	if err != nil {
		return evmSwapState{}, err
	}
	if len(poolCode) <= 2 {
		return evmSwapState{}, swapDomainError(SwapQuoteInvalidPoolState)
	}
	factoryPair, err := parseSwapAddressWord(factoryPairRaw)
	if err != nil {
		return evmSwapState{}, err
	}
	if factoryPair != normalized.pool.Address {
		return evmSwapState{}, swapDomainError(SwapQuoteProgramMismatch)
	}
	pairFactory, err := parseSwapAddressWord(pairFactoryRaw)
	if err != nil {
		return evmSwapState{}, err
	}
	if pairFactory != normalized.dex.ProgramAddress {
		return evmSwapState{}, swapDomainError(SwapQuoteProgramMismatch)
	}
	pairToken0, err := parseSwapAddressWord(pairToken0Raw)
	if err != nil {
		return evmSwapState{}, err
	}
	pairToken1, err := parseSwapAddressWord(pairToken1Raw)
	if err != nil {
		return evmSwapState{}, err
	}
	if pairToken0 != *token0.Address || pairToken1 != *token1.Address {
		return evmSwapState{}, swapDomainError(SwapQuotePoolTokenMismatch)
	}
	reserves, err := parseSwapReserves(reservesRaw)
	if err != nil {
		return evmSwapState{}, err
	}
	state.reserves = reserves
	return state, nil
}

func (s *SwapClient) currentClockSeconds() int64 {
	if s.clock != nil {
		return s.clock()
	}
	return time.Now().Unix()
}

func (s *SwapClient) assertFreshness(state evmSwapState, freshness normalizedFreshness) error {
	now := big.NewInt(s.currentClockSeconds())
	for _, timestamp := range []*big.Int{state.initial.timestamp, state.latestAfterReads.timestamp} {
		age := new(big.Int).Sub(now, timestamp)
		if age.Sign() < 0 {
			if new(big.Int).Neg(age).Cmp(new(big.Int).SetUint64(freshness.maxClockSkewSeconds)) > 0 {
				return swapDomainError(SwapQuoteStateStale)
			}
		} else if age.Cmp(new(big.Int).SetUint64(freshness.maxBlockAgeSeconds)) > 0 {
			return swapDomainError(SwapQuoteStateStale)
		}
	}
	if state.latestAfterReads.number.Cmp(state.initial.number) < 0 {
		return swapDomainError(SwapQuoteStateStale)
	}
	lag := new(big.Int).Sub(state.latestAfterReads.number, state.initial.number)
	if lag.Cmp(new(big.Int).SetUint64(freshness.maxBlockLag)) > 0 {
		return swapDomainError(SwapQuoteStateStale)
	}
	if state.latestAfterReads.number.Cmp(state.initial.number) == 0 && state.latestAfterReads.hash != state.initial.hash {
		return swapDomainError(SwapQuoteStateStale)
	}
	if state.latestAfterReads.number.Cmp(state.initial.number) > 0 && state.latestAfterReads.timestamp.Cmp(state.initial.timestamp) < 0 {
		return swapDomainError(SwapQuoteStateStale)
	}
	if state.latestAfterReads.number.Cmp(state.initial.number) == 0 &&
		state.latestAfterReads.hash == state.initial.hash &&
		state.latestAfterReads.timestamp.Cmp(state.initial.timestamp) != 0 {
		return swapDomainError(SwapQuoteStateStale)
	}
	return nil
}
