package erpc

import "testing"

func TestKaiaSealedReads(t *testing.T) {
	testLaterEVM(t, "kaia", func(transport *c1HTTPTransport) sealedEVMTestClient {
		return newKaiaClient(transport).RPC
	})
}
