package erpc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// What applies when a program leaves a field at zero. The record of the public
// API does not show it. All languages share the table of these values.

type defaultValues struct {
	Addresses      map[string]string `json:"addresses"`
	BatchLimit     int               `json:"batchLimit"`
	TimeoutSeconds int               `json:"timeoutSeconds"`
	WebSockets     map[string]string `json:"webSockets"`
}

func readFixture(t *testing.T, name string, value any) {
	t.Helper()
	content, err := os.ReadFile(goFixturePath(name))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(content, value); err != nil {
		t.Fatal(err)
	}
}

type jsonRPC interface {
	Batch(context.Context, []BatchCall) ([]json.RawMessage, error)
	Request(context.Context, string, any, any) error
}

// One call to each chain, and to each index of Avalanche.
func chainCalls(ctx context.Context, client *Client) map[string]func() error {
	rpc := func(rpc jsonRPC, method string) func() error {
		return func() error { return rpc.Request(ctx, method, []any{}, new(any)) }
	}
	index := client.Avalanche.Index
	return map[string]func() error{
		"solana":      rpc(client.Solana.RPC, "getSlot"),
		"ethereum":    rpc(client.Ethereum.RPC, "eth_chainId"),
		"bitcoin":     rpc(client.Bitcoin.RPC, "getblockcount"),
		"avalanche":   rpc(client.Avalanche.RPC, "eth_chainId"),
		"base":        rpc(client.Base.RPC, "eth_chainId"),
		"arbitrum":    rpc(client.Arbitrum.RPC, "eth_chainId"),
		"polygon":     rpc(client.Polygon.RPC, "eth_chainId"),
		"bsc":         rpc(client.Bsc.RPC, "eth_chainId"),
		"optimism":    rpc(client.Optimism.RPC, "eth_chainId"),
		"kaia":        rpc(client.Kaia.RPC, "eth_chainId"),
		"soneium":     rpc(client.Soneium.RPC, "eth_chainId"),
		"monad":       rpc(client.Monad.RPC, "eth_chainId"),
		"hyperliquid": rpc(client.Hyperliquid.RPC, "eth_chainId"),
		"arc":         rpc(client.Arc.RPC, "eth_chainId"),
		"robinhood":   rpc(client.Robinhood.RPC, "eth_chainId"),
		"near":        rpc(client.Near.RPC, "status"),
		"tron":        rpc(client.Tron.RPC, "eth_chainId"),
		"sui":         func() error { _, err := client.Sui.GRPC.GetServiceInfo(ctx); return err },

		"avalancheCChainBlocks":       rpc(index.CChainBlocks, "getLastAccepted"),
		"avalanchePChainBlocks":       rpc(index.PChainBlocks, "getLastAccepted"),
		"avalancheXChainBlocks":       rpc(index.XChainBlocks, "getLastAccepted"),
		"avalancheXChainTransactions": rpc(index.XChainTransactions, "getLastAccepted"),
		"tronWallet":                  func() error { _, err := client.Tron.Wallet.GetNowBlock(ctx); return err },
	}
}

// recordingClient notes the address that a request asks and the time that it may take. It never answers.
func recordingClient(asked *string, limit *time.Duration) *http.Client {
	return &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		*asked = request.URL.Scheme + "://" + request.URL.Host + request.URL.Path
		deadline, _ := request.Context().Deadline()
		*limit = time.Until(deadline)
		return nil, errors.New("recorded")
	})}
}

// One request to each service, from clients with the given time limit.
func serviceCalls(t *testing.T, httpClient *http.Client, timeout time.Duration) map[string]func() error {
	t.Helper()
	client, err := NewClient(Config{APIKey: "test-secret", HTTPClient: httpClient, Timeout: timeout})
	if err != nil {
		t.Fatal(err)
	}
	cloud, err := NewCloudClient(CloudConfig{AccessToken: "test-secret", HTTPClient: httpClient, Timeout: timeout})
	if err != nil {
		t.Fatal(err)
	}
	newBridge := func(localBuild *MayanSwiftV2LocalBuildConfig, deadline string) *MayanSwiftV2BridgeClient {
		bridge, err := NewMayanSwiftV2BridgeClient(MayanSwiftV2BridgeConfig{
			HTTPClient: httpClient, LocalBuild: localBuild, Timeout: timeout,
		})
		if err != nil {
			t.Fatal(err)
		}
		seconds, err := strconv.ParseInt(deadline, 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		bridge.clock = func() int64 { return seconds - int64(bridgeDefaultQuoteValidity) }
		return bridge
	}
	quote, sourceSwap := bridgeInput(t, "prepare-eurc-ethereum-to-solana")
	bridge := newBridge(nil, sourceSwap.Quote.Deadline)
	bridgeWithLocalBuild := newBridge(&MayanSwiftV2LocalBuildConfig{}, sourceSwap.Quote.Deadline)
	_, transfer := bridgeInput(t, "prepare-usdc-solana-to-ethereum")
	bridgeWithNode := newBridge(&MayanSwiftV2LocalBuildConfig{
		SolanaRPC: &RPCEndpointConfig{HTTPURL: "https://node.example.test"},
	}, transfer.Quote.Deadline)

	ctx := context.Background()
	calls := map[string]func() error{
		"account":             func() error { _, err := client.Account.GetTokenBalance(ctx); return err },
		"usage":               func() error { _, err := client.Usage.GetMonthlyAPIKeyUsage(ctx, ""); return err },
		"cloudUsage":          func() error { _, err := cloud.Usage.GetMonthlyAPIKeyUsage(ctx, ""); return err },
		"cloudCatalog":        func() error { _, err := cloud.Catalog.List(ctx); return err },
		"cloudCredit":         func() error { _, err := cloud.Credit.Get(ctx); return err },
		"cloudResources":      func() error { _, err := cloud.Resources.List(ctx); return err },
		"cloudResource":       func() error { _, err := cloud.Resources.Get(ctx, "vps1"); return err },
		"cloudResourceStatus": func() error { _, err := cloud.Resources.GetStatus(ctx, "vps1"); return err },
		"bridgeQuote":         func() error { _, err := bridge.QuoteExactInput(ctx, quote); return err },
		"bridgeStatus": func() error {
			_, err := bridge.GetStatus(ctx, MayanSwiftV2StatusRequest{
				SourceChainID: "eip155:1", SourceTransactionHash: "0x" + strings.Repeat("1", 64),
			})
			return err
		},
		"bridgeSourceSwap": func() error { _, err := bridge.PrepareSourceSwap(ctx, sourceSwap); return err },
		"bridgeSourceSwapWithLocalBuild": func() error {
			_, err := bridgeWithLocalBuild.PrepareSourceSwap(ctx, sourceSwap)
			return err
		},
		"bridgeOwnNode": func() error {
			plan, err := bridgeWithNode.PrepareSourceSwap(ctx, transfer) // This sends no request.
			if err != nil {
				return err
			}
			_, err = bridgeWithNode.BuildLocalUnsigned(ctx, MayanSwiftV2LocalBuildRequest{
				Quote: transfer.Quote, SwapperAddress: transfer.SwapperAddress,
				DestinationAddress: transfer.DestinationAddress, OrderNonce: transfer.OrderNonce, SourceSwapPlan: plan,
			})
			return err
		},
	}
	maps.Copy(calls, chainCalls(ctx, client))
	return calls
}

func TestEachServiceIsAskedAtItsDocumentedAddressAndForTheTimeLimit(t *testing.T) {
	var defaults defaultValues
	readFixture(t, "default-values.json", &defaults)
	defaults.Addresses["bridgeSourceSwapWithLocalBuild"] = defaults.Addresses["bridgeSourceSwap"]
	defaults.Addresses["bridgeOwnNode"] = "https://node.example.test"
	defaults.Addresses["tronWallet"] = "https://tron.erpc.global/wallet/getnowblock"

	var asked string
	var limit time.Duration
	httpClient := recordingClient(&asked, &limit)
	for timeout, want := range map[time.Duration]time.Duration{
		0:               time.Duration(defaults.TimeoutSeconds) * time.Second,
		7 * time.Second: 7 * time.Second,
	} {
		calls := serviceCalls(t, httpClient, timeout)
		for name, address := range defaults.Addresses {
			asked, limit = "", 0
			if calls[name]() == nil {
				t.Errorf("%s: no error", name)
			}
			if strings.TrimSuffix(asked, "/") != strings.TrimSuffix(address, "/") {
				t.Errorf("%s: asked %q, want %q", name, asked, address)
			}
			if limit.Round(time.Second) != want {
				t.Errorf("%s: the request may take %s, want %s", name, limit, want)
			}
		}
	}
}

// ownNodes returns the settings of a client that asks its own node for each chain.
func ownNodes(host string) Config {
	config := Config{SuiGRPCWeb: &SuiGRPCWebEndpointConfig{BaseURL: "http://" + host}}
	for fields, i := reflect.ValueOf(&config).Elem(), 0; i < fields.NumField(); i++ {
		if fields.Field(i).Type() == reflect.TypeFor[*RPCEndpointConfig]() {
			fields.Field(i).Set(reflect.ValueOf(&RPCEndpointConfig{HTTPURL: "http://" + host}))
		}
	}
	node := &RPCEndpointConfig{HTTPURL: "http://" + host, WebSocketURL: "ws://" + host}
	config.SolanaRPC, config.EthereumRPC, config.AvalancheCRPC, config.BaseRPC = node, node, node, node
	return config
}

func TestEachRequestToAnOwnNodeMayTakeTheTimeLimitOfTheClient(t *testing.T) {
	const timeout = 7 * time.Second
	var asked string
	var limit time.Duration
	config := ownNodes("node.example.test")
	config.HTTPClient, config.Timeout = recordingClient(&asked, &limit), timeout
	client, err := NewClient(config)
	if err != nil {
		t.Fatal(err)
	}
	for name, call := range chainCalls(context.Background(), client) {
		if strings.Contains(name, "Chain") {
			continue // An own node has no index of Avalanche.
		}
		limit = 0
		if call() == nil || limit.Round(time.Second) != timeout {
			t.Errorf("%s: the request may take %s, want %s", name, limit, timeout)
		}
	}
}

func TestEachSubscriptionMayTakeTheTimeLimitOfTheClient(t *testing.T) {
	silent, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = silent.Close() }()
	host := silent.Addr().String()
	url := "http://" + host
	open := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil); err == nil {
			defer func() { _ = conn.Close() }()
			for err == nil {
				_, _, err = conn.ReadMessage() // No request gets an answer.
			}
		}
	}))
	defer open.Close()
	for kind, config := range map[string]Config{
		"hosted":    {APIKey: "test-secret", Endpoint: url, AvalancheEndpoint: url, BaseEndpoint: url},
		"own nodes": ownNodes(host),
		"open":      ownNodes(strings.TrimPrefix(open.URL, "http://")),
	} {
		config.Timeout = 50 * time.Millisecond
		client, err := NewClient(config)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		for name, subscribe := range map[string]func() (*Subscription, error){
			"solana":    func() (*Subscription, error) { return client.Solana.Subscriptions.AccountSubscribe(ctx, "address") },
			"ethereum":  func() (*Subscription, error) { return client.Ethereum.Subscriptions.Subscribe(ctx, "newHeads") },
			"avalanche": func() (*Subscription, error) { return client.Avalanche.Subscriptions.Subscribe(ctx, "newHeads") },
			"base":      func() (*Subscription, error) { return client.Base.Subscriptions.Subscribe(ctx, "newHeads") },
		} {
			if _, err := subscribe(); err == nil || ctx.Err() != nil {
				t.Errorf("%s, %s: the time limit does not end the subscription: %v", kind, name, err)
			}
		}
	}
}

func TestEachWebSocketIsOpenedAtItsDocumentedAddress(t *testing.T) {
	var defaults defaultValues
	readFixture(t, "default-values.json", &defaults)
	client, err := NewClient(Config{APIKey: "test-secret"})
	if err != nil {
		t.Fatal(err)
	}
	opened := map[string]string{
		"solana":    client.Solana.Subscriptions.Endpoint(),
		"ethereum":  client.Ethereum.Subscriptions.Endpoint(),
		"avalanche": client.Avalanche.Subscriptions.Endpoint(),
		"base":      client.Base.Subscriptions.Endpoint(),
	}
	if !reflect.DeepEqual(opened, defaults.WebSockets) {
		t.Errorf("opened at %v, want %v", opened, defaults.WebSockets)
	}
}

// bridgeInput returns the quote of a fixture case, which Mayan signed, as a request
// and as what a local build starts from.
func bridgeInput(t *testing.T, caseID string) (MayanSwiftV2QuoteRequest, MayanSwiftV2LocalContext) {
	t.Helper()
	var fixture struct {
		Cases []struct {
			CaseID  string                   `json:"caseId"`
			QuoteID string                   `json:"quoteId"`
			Context MayanSwiftV2LocalContext `json:"context"`
		} `json:"cases"`
		Quotes []struct {
			QuoteID         string            `json:"quoteId"`
			NormalizedQuote MayanSwiftV2Quote `json:"normalizedQuote"`
		} `json:"quotes"`
	}
	readFixture(t, "mayan-swift-v2-local-build-cases.json", &fixture)
	for _, entry := range fixture.Cases {
		if entry.CaseID != caseID {
			continue
		}
		for _, quote := range fixture.Quotes {
			if quote.QuoteID == entry.QuoteID {
				entry.Context.Quote = quote.NormalizedQuote
			}
		}
		quote := entry.Context.Quote
		return MayanSwiftV2QuoteRequest{
			SourceChainID: quote.SourceChainID, DestinationChainID: quote.DestinationChainID,
			SourceTokenDeploymentID:      quote.SourceTokenDeploymentID,
			DestinationTokenDeploymentID: quote.DestinationTokenDeploymentID,
			AmountIn:                     quote.AmountIn, SlippageBps: quote.SlippageBps,
		}, entry.Context
	}
	t.Fatalf("the fixture has no case %s", caseID)
	return MayanSwiftV2QuoteRequest{}, MayanSwiftV2LocalContext{}
}

func TestABridgeQuoteMustStayValidFor60Seconds(t *testing.T) {
	config, err := normalizeBridgeConfig(MayanSwiftV2BridgeConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if config.quoteValidity != 60 {
		t.Errorf("quote validity = %v, want 60", config.quoteValidity)
	}
}

func TestABatchHoldsTheDocumentedNumberOfCalls(t *testing.T) {
	var defaults defaultValues
	readFixture(t, "default-values.json", &defaults)

	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		var calls []struct {
			ID uint64 `json:"id"`
		}
		if err := json.NewDecoder(request.Body).Decode(&calls); err != nil {
			return nil, err
		}
		answers := make([]map[string]any, len(calls))
		for index, call := range calls {
			answers[index] = map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": 1}
		}
		body, err := json.Marshal(answers)
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(body))}, err
	})}
	hosted, err := NewClient(Config{APIKey: "test-secret", HTTPClient: httpClient})
	if err != nil {
		t.Fatal(err)
	}
	direct, err := NewClient(Config{
		EthereumRPC: &RPCEndpointConfig{HTTPURL: "https://node.example.test"}, HTTPClient: httpClient,
	})
	if err != nil {
		t.Fatal(err)
	}
	calls := make([]BatchCall, defaults.BatchLimit+1)
	for index := range calls {
		calls[index] = BatchCall{Method: "eth_chainId"}
	}
	for name, rpc := range map[string]jsonRPC{
		"hosted Ethereum": hosted.Ethereum.RPC, "hosted Avalanche": hosted.Avalanche.RPC, "own node": direct.Ethereum.RPC,
	} {
		if results, err := rpc.Batch(context.Background(), calls[1:]); err != nil || len(results) != defaults.BatchLimit {
			t.Errorf("%s: %d calls returned %d results and %v", name, defaults.BatchLimit, len(results), err)
		}
		var refused *Error
		if _, err := rpc.Batch(context.Background(), calls); !errors.As(err, &refused) || refused.Kind != ErrorInvalidResponse {
			t.Errorf("%s: %d calls returned %v", name, len(calls), err)
		}
	}
}
