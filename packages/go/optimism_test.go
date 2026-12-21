package erpc

import "testing"

func TestOptimismSealedReads(t *testing.T) {
	testLaterEVM(t, "optimism", func(transport *c1HTTPTransport) sealedEVMTestClient {
		return newOptimismClient(transport).RPC
	})
}
