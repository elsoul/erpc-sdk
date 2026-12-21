package erpc

// HyperliquidClient groups Hyperliquid JSON-RPC.
type HyperliquidClient struct{ RPC *HyperliquidRPCClient }

func newHyperliquidClient(transport *c1HTTPTransport) *HyperliquidClient {
	return &HyperliquidClient{RPC: newHyperliquidRPCClient(transport)}
}
