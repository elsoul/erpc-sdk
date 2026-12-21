package erpc

// ArbitrumClient groups Arbitrum JSON-RPC.
type ArbitrumClient struct{ RPC *ArbitrumRPCClient }

func newArbitrumClient(transport *c1HTTPTransport) *ArbitrumClient {
	return &ArbitrumClient{RPC: newArbitrumRPCClient(transport)}
}
