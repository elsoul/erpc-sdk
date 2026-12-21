package erpc

import "testing"

func TestBscSealedReads(t *testing.T) {
	testLaterEVM(t, "bsc", func(transport *c1HTTPTransport) sealedEVMTestClient {
		return newBscClient(transport).RPC
	})
}
