package erpc

// BscClient groups Bsc JSON-RPC.
type BscClient struct{ RPC *BscRPCClient }

func newBscClient(transport *c1HTTPTransport) *BscClient {
	return &BscClient{RPC: newBscRPCClient(transport)}
}
