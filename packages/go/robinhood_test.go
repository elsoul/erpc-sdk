package erpc

import "testing"

func TestRobinhoodSealedReads(t *testing.T) {
	testLaterEVM(t, "robinhood", func(transport *c1HTTPTransport, _ c1EVMFacts) sealedEVMTestClient {
		return newRobinhoodClient(transport).RPC
	})
}
