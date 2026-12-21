package erpc

import "testing"

func TestSoneiumSealedReads(t *testing.T) {
	testLaterEVM(t, "soneium", func(transport *c1HTTPTransport, _ c1EVMFacts) sealedEVMTestClient {
		return newSoneiumClient(transport).RPC
	})
}
