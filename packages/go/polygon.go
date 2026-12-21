package erpc

// PolygonClient groups Polygon JSON-RPC.
type PolygonClient struct{ RPC *PolygonRPCClient }

func newPolygonClient(transport *c1HTTPTransport) *PolygonClient {
	return &PolygonClient{RPC: newPolygonRPCClient(transport)}
}
