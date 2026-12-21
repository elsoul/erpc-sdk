package erpc

// KaiaClient groups Kaia JSON-RPC.
type KaiaClient struct{ RPC *KaiaRPCClient }

func newKaiaClient(transport *c1HTTPTransport) *KaiaClient {
	return &KaiaClient{RPC: newKaiaRPCClient(transport)}
}
