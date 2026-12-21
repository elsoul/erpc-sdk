package erpc

import "testing"

func TestHyperliquidSealedReads(t *testing.T) {
	testLaterEVM(t, "hyperliquid", func(transport *c1HTTPTransport) sealedEVMTestClient {
		return newHyperliquidClient(transport).RPC
	})
}
