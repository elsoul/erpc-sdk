package erpc

import "testing"

func TestArcSealedReads(t *testing.T) {
	testLaterEVM(t, "arc", func(transport *c1HTTPTransport) sealedEVMTestClient {
		return newArcClient(transport).RPC
	})
}
