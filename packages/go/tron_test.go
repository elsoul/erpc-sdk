package erpc

import "testing"

func TestTronReadsOfEarlierReleases(t *testing.T) {
	testLaterEVM(t, "tron", func(transport *c1HTTPTransport) sealedEVMTestClient {
		return newTronRPCClient(transport)
	})
}
