package erpc

import "context"

type c1EVMFacts struct {
	methods map[string]string
}

func c1EVMEndpoint(transport *c1HTTPTransport) string {
	if transport == nil {
		return ""
	}
	return transport.publicEndpoint
}

func c1EVMRequest(transport *c1HTTPTransport, facts c1EVMFacts, ctx context.Context, publicName string, params ...any) (string, error) {
	method, err := facts.wire(publicName)
	if err != nil {
		return "", err
	}
	return transport.requestEVM(ctx, method, params)
}

func (facts c1EVMFacts) wire(publicName string) (string, error) {
	method, ok := facts.methods[publicName]
	if !ok || method == "" {
		return "", sdkError(ErrorConfig, "sealed EVM method is absent from the accepted contract")
	}
	return method, nil
}

type TronClient struct{ RPC *TronRPCClient }
type TronRPCClient struct {
	transport *c1HTTPTransport
	facts     c1EVMFacts
}

func newTronClient(transport *c1HTTPTransport, facts c1EVMFacts) *TronClient {
	return &TronClient{RPC: &TronRPCClient{transport: transport, facts: facts}}
}
func (client *TronRPCClient) Endpoint() string { return c1EVMEndpoint(client.transport) }
func (client *TronRPCClient) request(ctx context.Context, name string, params ...any) (string, error) {
	return c1EVMRequest(client.transport, client.facts, ctx, name, params...)
}
func (client *TronRPCClient) EthChainID(ctx context.Context) (string, error) {
	return client.request(ctx, "EthChainID")
}
func (client *TronRPCClient) EthGetBalance(ctx context.Context, params ...any) (string, error) {
	return client.request(ctx, "EthGetBalance", params...)
}
func (client *TronRPCClient) EthCall(ctx context.Context, params ...any) (string, error) {
	return client.request(ctx, "EthCall", params...)
}
