package erpc

// MonadClient groups Monad JSON-RPC.
type MonadClient struct{ RPC *MonadRPCClient }

func newMonadClient(transport *c1HTTPTransport) *MonadClient {
	return &MonadClient{RPC: newMonadRPCClient(transport)}
}
