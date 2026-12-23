package erpc

// This file holds the swap client and its transports. The swap_*.go files beside
// it hold the work behind its quote, prepare, and simulate calls.

// SwapClient provides configured RPC-backed quote methods.
type SwapClient struct {
	ethereum  *httpRPCTransport
	avalanche *httpRPCTransport
	// clock is intentionally private and is only set by package tests for
	// deterministic fixture capture. Production clients use time.Now.
	clock func() int64
}

func newSwapClient(ethereum, avalanche *httpRPCTransport) *SwapClient {
	return &SwapClient{ethereum: ethereum, avalanche: avalanche}
}

func (s *SwapClient) executionTransportFor(normalized normalizedSwapRequest) (*httpRPCTransport, error) {
	ids := DexChainIDs()
	switch normalized.chainID {
	case ids["ethereum"]:
		return s.ethereum, nil
	case ids["avalancheC"]:
		return s.avalanche, nil
	default:
		return nil, executionDomainError(SwapExecutionUnsupported)
	}
}
