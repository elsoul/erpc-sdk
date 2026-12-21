package erpc

// BaseClient groups Base JSON-RPC and subscriptions.
type BaseClient struct {
	RPC           *BaseRPCClient
	Subscriptions *EthereumSubscriptions
}

func newBaseClient(transport *c1HTTPTransport, ws *webSocketTransport) *BaseClient {
	return &BaseClient{RPC: newBaseRPCClient(transport), Subscriptions: &EthereumSubscriptions{transport: ws}}
}
