package erpc

import "testing"

func TestBscSealedReads(t *testing.T) {
	testLaterEVM(t, "bsc", func(transport *c1HTTPTransport, _ c1EVMFacts) sealedEVMTestClient {
		return newBscClient(transport).RPC
	})
}
