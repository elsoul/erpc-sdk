package erpc

import "testing"

func TestMonadSealedReads(t *testing.T) {
	testLaterEVM(t, "monad", func(transport *c1HTTPTransport) sealedEVMTestClient {
		return newMonadClient(transport).RPC
	})
}
