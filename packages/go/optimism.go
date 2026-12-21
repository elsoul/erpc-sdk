package erpc

// OptimismClient groups Optimism JSON-RPC.
type OptimismClient struct{ RPC *OptimismRPCClient }

func newOptimismClient(transport *c1HTTPTransport) *OptimismClient {
	return &OptimismClient{RPC: newOptimismRPCClient(transport)}
}
