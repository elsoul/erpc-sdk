package erpc

// RobinhoodClient groups Robinhood JSON-RPC.
type RobinhoodClient struct{ RPC *RobinhoodRPCClient }

func newRobinhoodClient(transport *c1HTTPTransport) *RobinhoodClient {
	return &RobinhoodClient{RPC: newRobinhoodRPCClient(transport)}
}
