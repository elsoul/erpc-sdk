package erpc

// ArcClient groups Arc JSON-RPC.
type ArcClient struct{ RPC *ArcRPCClient }

func newArcClient(transport *c1HTTPTransport) *ArcClient {
	return &ArcClient{RPC: newArcRPCClient(transport)}
}
