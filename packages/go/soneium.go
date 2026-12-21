package erpc

// SoneiumClient groups Soneium JSON-RPC.
type SoneiumClient struct{ RPC *SoneiumRPCClient }

func newSoneiumClient(transport *c1HTTPTransport) *SoneiumClient {
	return &SoneiumClient{RPC: newSoneiumRPCClient(transport)}
}
