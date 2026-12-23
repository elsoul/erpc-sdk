package erpc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// What applies when a program leaves a field at zero. The record of the public
// API does not show it. All languages share the table of these values.

type defaultValues struct {
	Addresses      map[string]string `json:"addresses"`
	BatchLimit     int               `json:"batchLimit"`
	TimeoutSeconds int               `json:"timeoutSeconds"`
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

func TestEachServiceIsAskedAtItsDocumentedAddressAndForTheDocumentedTime(t *testing.T) {
	var defaults defaultValues
	readFixture(t, "default-values.json", &defaults)

	var asked string
	var limit time.Duration
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		asked = request.URL.Scheme + "://" + request.URL.Host + request.URL.Path
		deadline, _ := request.Context().Deadline()
		limit = time.Until(deadline)
		return nil, errors.New("recorded")
	})}
	client, err := NewClient(Config{APIKey: "test-secret", HTTPClient: httpClient})
	if err != nil {
		t.Fatal(err)
	}
	cloud, err := NewCloudClient(CloudConfig{AccessToken: "test-secret", HTTPClient: httpClient})
	if err != nil {
		t.Fatal(err)
	}
	quote, sourceSwap := documentedSourceSwap(t)
	deadline, err := strconv.ParseInt(sourceSwap.Quote.Deadline, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	newBridge := func(localBuild *MayanSwiftV2LocalBuildConfig) *MayanSwiftV2BridgeClient {
		bridge, err := NewMayanSwiftV2BridgeClient(MayanSwiftV2BridgeConfig{HTTPClient: httpClient, LocalBuild: localBuild})
		if err != nil {
			t.Fatal(err)
		}
		bridge.clock = func() int64 { return deadline - int64(bridgeDefaultQuoteValidity) }
		return bridge
	}
	bridge, bridgeWithLocalBuild := newBridge(nil), newBridge(&MayanSwiftV2LocalBuildConfig{})

	ctx := context.Background()
	rpc := func(rpc jsonRPC, method string) func() error {
		return func() error { return rpc.Request(ctx, method, []any{}, new(any)) }
	}
	calls := map[string]func() error{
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
		"account":     func() error { _, err := client.Account.GetTokenBalance(ctx); return err },
		"usage":       func() error { _, err := client.Usage.GetMonthlyAPIKeyUsage(ctx, ""); return err },
		"cloudUsage":  func() error { _, err := cloud.Usage.GetMonthlyAPIKeyUsage(ctx, ""); return err },
		"bridgeQuote": func() error { _, err := bridge.QuoteExactInput(ctx, quote); return err },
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
	}
	defaults.Addresses["bridgeSourceSwapWithLocalBuild"] = defaults.Addresses["bridgeSourceSwap"]
	for name, address := range defaults.Addresses {
		asked, limit = "", 0
		if calls[name]() == nil {
			t.Errorf("%s: no error", name)
		}
		if strings.TrimSuffix(asked, "/") != strings.TrimSuffix(address, "/") {
			t.Errorf("%s: asked %q, want %q", name, asked, address)
		}
		if limit.Round(time.Second) != time.Duration(defaults.TimeoutSeconds)*time.Second {
			t.Errorf("%s: the request may take %s, want %d s", name, limit, defaults.TimeoutSeconds)
		}
	}
}

// documentedSourceSwap returns a quote that Mayan signed, as a request and as
// what a local build starts from.
func documentedSourceSwap(t *testing.T) (MayanSwiftV2QuoteRequest, MayanSwiftV2LocalContext) {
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
		if entry.CaseID != "prepare-eurc-ethereum-to-solana" {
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
	t.Fatal("the fixture has no local build from Ethereum")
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
