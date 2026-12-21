package erpc

import "testing"

func TestRobinhoodSealedReads(t *testing.T) {
	testLaterEVM(t, "robinhood", func(transport *c1HTTPTransport) sealedEVMTestClient {
		return newRobinhoodClient(transport).RPC
	})
}
