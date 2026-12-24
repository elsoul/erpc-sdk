package erpc

import (
	"context"
	"fmt"
	"net/url"
	"strings"
)

// TronClient groups the JSON-RPC methods of a TRON node and its HTTP API.
type TronClient struct {
	RPC *TronRPCClient
	// Wallet is the node's /wallet API: the latest state, and broadcasting.
	Wallet *TronWalletClient
	// WalletSolidity is the node's /walletsolidity API: solidified state only.
	WalletSolidity *TronWalletSolidityClient
}

// TronWalletClient calls the /wallet API of a TRON node. An answer that carries
// an "Error" or a "code" is returned as the node sent it. Numbers in a result
// are json.Number.
type TronWalletClient struct{ tronWalletHTTP }

// TronWalletSolidityClient calls the /walletsolidity API of a TRON node. An
// answer that carries an "Error" is returned as the node sent it. Numbers in a
// result are json.Number.
type TronWalletSolidityClient struct{ tronWalletSolidityHTTP }

func newTronClient(rpc, http *c1HTTPTransport) *TronClient {
	transport := &tronHTTPTransport{http}
	return &TronClient{
		RPC:            newTronRPCClient(rpc),
		Wallet:         &TronWalletClient{tronWalletHTTP{transport}},
		WalletSolidity: &TronWalletSolidityClient{tronWalletSolidityHTTP{transport}},
	}
}

// Endpoint returns the origin of the HTTP API, or "" when it is not configured.
func (c *TronWalletClient) Endpoint() string { return c.http.endpoint() }

// String shows the origin of the HTTP API.
func (c *TronWalletClient) String() string {
	return fmt.Sprintf("TronWalletClient{Endpoint:%q}", c.Endpoint())
}

// GoString returns the text of String.
func (c *TronWalletClient) GoString() string { return c.String() }

// Endpoint returns the origin of the HTTP API, or "" when it is not configured.
func (c *TronWalletSolidityClient) Endpoint() string { return c.http.endpoint() }

// String shows the origin of the HTTP API.
func (c *TronWalletSolidityClient) String() string {
	return fmt.Sprintf("TronWalletSolidityClient{Endpoint:%q}", c.Endpoint())
}

// GoString returns the text of String.
func (c *TronWalletSolidityClient) GoString() string { return c.String() }

// tronHTTPTransport posts one JSON object to a path under the endpoint. The
// answer is the result itself, without a JSON-RPC envelope.
type tronHTTPTransport struct{ http *c1HTTPTransport }

func (t *tronHTTPTransport) endpoint() string {
	if t == nil {
		return ""
	}
	return t.http.publicEndpoint
}

func (t *tronHTTPTransport) post(ctx context.Context, path string, body any) (any, error) {
	if t == nil {
		return nil, sdkError(ErrorConfig, "TRON client is not initialized; create it with NewClient")
	}
	if err := t.http.ensureConfigured(); err != nil {
		return nil, err
	}
	payload, err := jsonObject(body)
	if err != nil {
		return nil, err
	}
	answer, err := t.http.postTo(ctx, appendedPath(t.http.requestEndpoint.get(), path), payload)
	if err != nil {
		return nil, err
	}
	return decodeC1JSON(answer)
}

// appendedPath keeps the endpoint's own path, with its escapes, and its query.
func appendedPath(endpoint *url.URL, path string) *url.URL {
	appended := *endpoint
	appended.RawPath = strings.TrimRight(endpoint.EscapedPath(), "/") + path
	// EscapedPath is always a valid encoding, so this cannot fail.
	appended.Path, _ = url.PathUnescape(appended.RawPath)
	return &appended
}
