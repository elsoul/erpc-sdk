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
	initial, err := s.blockHeader(ctx, transport, "latest")
	if err != nil {
		return evmSwapState{}, err
	}
	selector := initial.selector()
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
	factoryPairRaw, err := s.callContract(ctx, transport, normalized.dex.ProgramAddress, pairData, selector)
	if err != nil {
		return evmSwapState{}, err
	}
	pairFactoryRaw, err := s.callContract(ctx, transport, normalized.pool.Address, pairFactorySelector, selector)
	if err != nil {
		return evmSwapState{}, err
	}
	pairToken0Raw, err := s.callContract(ctx, transport, normalized.pool.Address, pairToken0Selector, selector)
	if err != nil {
		return evmSwapState{}, err
	}
	pairToken1Raw, err := s.callContract(ctx, transport, normalized.pool.Address, pairToken1Selector, selector)
	if err != nil {
		return evmSwapState{}, err
	}
	reservesRaw, err := s.callContract(ctx, transport, normalized.pool.Address, pairGetReservesSelector, selector)
	if err != nil {
		return evmSwapState{}, err
	}
	latest, err := s.blockHeader(ctx, transport, "latest")
	if err != nil {
		return evmSwapState{}, err
	}
	reread, err := s.blockHeader(ctx, transport, "0x"+initial.number.Text(16))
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
	invalid := swapDomainError(SwapQuoteInvalidPoolState)
	factoryCode, err := parseSwapHexBytes(factoryCodeRaw, 0, invalid)
	if err != nil {
		return evmSwapState{}, err
	}
	if len(factoryCode) <= 2 {
		return evmSwapState{}, swapDomainError(SwapQuoteProgramMismatch)
	}
	poolCode, err := parseSwapHexBytes(poolCodeRaw, 0, invalid)
	if err != nil {
		return evmSwapState{}, err
	}
	if len(poolCode) <= 2 {
		return evmSwapState{}, invalid
	}
	factoryPair, err := parseSwapAddressWord(factoryPairRaw, invalid)
	if err != nil {
		return evmSwapState{}, err
	}
	if factoryPair != normalized.pool.Address {
		return evmSwapState{}, swapDomainError(SwapQuoteProgramMismatch)
	}
	pairFactory, err := parseSwapAddressWord(pairFactoryRaw, invalid)
	if err != nil {
		return evmSwapState{}, err
	}
	if pairFactory != normalized.dex.ProgramAddress {
		return evmSwapState{}, swapDomainError(SwapQuoteProgramMismatch)
	}
	pairToken0, err := parseSwapAddressWord(pairToken0Raw, invalid)
	if err != nil {
		return evmSwapState{}, err
	}
	pairToken1, err := parseSwapAddressWord(pairToken1Raw, invalid)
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

// assertStillFresh reads the latest block, and refuses a quote whose block has
// become too old.
func (s *SwapClient) assertStillFresh(ctx context.Context, transport *httpRPCTransport, quoted swapHeader, freshness normalizedFreshness) error {
	latest, err := s.blockHeader(ctx, transport, "latest")
	if err != nil {
		return err
	}
	return s.assertFreshness(evmSwapState{initial: quoted, latestAfterReads: latest}, freshness)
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
