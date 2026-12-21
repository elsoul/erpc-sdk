package erpc

import "testing"

func TestArcSealedReads(t *testing.T) {
	testLaterEVM(t, "arc", func(transport *c1HTTPTransport, _ c1EVMFacts) sealedEVMTestClient {
		return newArcClient(transport).RPC
	})
}
