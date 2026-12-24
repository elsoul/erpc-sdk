package erpc

import (
	"context"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"
)

// headerServer returns the URL of an endpoint, and a function that calls it and returns
// the headers that it got.
func headerServer(t *testing.T) (string, func(call func()) http.Header) {
	t.Helper()
	var got http.Header
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header
		w.WriteHeader(http.StatusTeapot)
	}))
	t.Cleanup(server.Close)
	return server.URL, func(call func()) http.Header {
		got = nil
		call()
		return got
	}
}

func expectHeaders(t *testing.T, got http.Header, want map[string][]string) {
	t.Helper()
	for name, values := range want {
		if !reflect.DeepEqual(got.Values(name), values) {
			t.Errorf("%s = %q, want %q", name, got.Values(name), values)
		}
	}
}

func TestTheSourceRPCOfALocalBuildGetsOneHeaderOfEachName(t *testing.T) {
	address, headersOf := headerServer(t)
	for _, headers := range []http.Header{
		{"Accept": {"text/html"}, "Content-Type": {"text/html"}, "X-Note": {"a", "b"}},
		{"accept": {"text/html"}, "CONTENT-TYPE": {"text/html"}, "x-note": {"a", "b"}},
		{"X-Note": {"a", "b"}, "x-note": {"old"}},
	} {
		client, err := NewMayanSwiftV2BridgeClient(MayanSwiftV2BridgeConfig{
			AllowUnauthenticatedBuild: true,
			LocalBuild:                &MayanSwiftV2LocalBuildConfig{EthereumRPC: &RPCEndpointConfig{HTTPURL: address, Headers: headers}},
		})
		if err != nil {
			t.Fatal(err)
		}
		config, err := localRPCConfigFor(client.localRuntime(), bridgeDirection{sourceChainID: bridgeEthereumChainID})
		if err != nil {
			t.Fatal(err)
		}
		expectHeaders(t, headersOf(func() {
			_, _ = localRPCRequest(context.Background(), client.localRuntime(), config, "eth_chainId", "[]")
		}), map[string][]string{"Accept": {"application/json"}, "Content-Type": {"application/json"}, "X-Note": {"a", "b"}})
	}
}

func TestTheHeadersOfTheSDKReplaceThoseOfTheCaller(t *testing.T) {
	address, headersOf := headerServer(t)
	headers := http.Header{
		"accept": {"text/html"}, "CONTENT-TYPE": {"text/html"}, "authorization": {"Basic own"}, "x-grpc-web": {"own"}, "x-note": {"a", "b"},
	}
	hosted, err := NewClient(Config{
		APIKey: "key", Endpoint: address, BaseEndpoint: address, SuiEndpoint: address, AccountEndpoint: address, Headers: headers,
	})
	if err != nil {
		t.Fatal(err)
	}
	node := &RPCEndpointConfig{HTTPURL: address, Headers: headers}
	direct, err := NewClient(Config{SolanaRPC: node, BaseRPC: node})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	json, own := []string{"application/json"}, []string{"Basic own"}
	for name, test := range map[string]struct {
		call                               func()
		accept, contentType, authorization []string
	}{
		// The hosted Solana RPC takes the key in its URL, and the SDK sends no Accept there.
		"hosted Solana":  {func() { _, _ = hosted.Solana.RPC.GetSlot(ctx) }, []string{"text/html"}, json, own},
		"hosted Base":    {func() { _, _ = hosted.Base.RPC.EthChainID(ctx) }, json, json, own},
		"hosted Bitcoin": {func() { _, _ = hosted.Bitcoin.RPC.GetBlockCount(ctx) }, json, json, []string{"Bearer key"}},
		"account":        {func() { _, _ = hosted.Account.GetTokenBalance(ctx) }, json, []string{"text/html"}, []string{"Bearer key"}},
		"Sui": {
			func() { _, _ = hosted.Sui.GRPC.GetServiceInfo(ctx) },
			[]string{SuiGRPCWebContentType}, []string{SuiGRPCWebContentType}, []string{"Bearer key"},
		},
		"direct Solana": {func() { _, _ = direct.Solana.RPC.GetSlot(ctx) }, json, json, own},
		"direct Base":   {func() { _, _ = direct.Base.RPC.EthChainID(ctx) }, json, json, own},
	} {
		t.Run(name, func(t *testing.T) {
			got := headersOf(test.call)
			expectHeaders(t, got, map[string][]string{
				"Accept": test.accept, "Content-Type": test.contentType, "Authorization": test.authorization, "X-Note": {"a", "b"},
			})
			if name == "Sui" {
				expectHeaders(t, got, map[string][]string{"X-Grpc-Web": {"1"}})
			}
		})
	}
}

func TestARequestHasOneOfTheCallersHeadersWithTheSameName(t *testing.T) {
	address, headersOf := headerServer(t)
	headers := http.Header{
		"X-NOTE": {"old"}, "X-Note": {"a", "b"}, "x-note": {"old"},
		"x-LAST": {"old"}, "x-last": {"c", "d"},
	}
	hosted, err := NewClient(Config{
		APIKey: "key", Endpoint: address, BaseEndpoint: address, NearEndpoint: address, TronEndpoint: address,
		SuiEndpoint: address, AccountEndpoint: address, UserEndpoint: address, Headers: headers,
	})
	if err != nil {
		t.Fatal(err)
	}
	node := &RPCEndpointConfig{HTTPURL: address, Headers: headers}
	direct, err := NewClient(Config{
		SolanaRPC: node, BaseRPC: node, BitcoinRPC: node, NearRPC: node, TronRPC: node, TronHTTP: node,
		SuiGRPCWeb: &SuiGRPCWebEndpointConfig{BaseURL: address, Headers: headers},
	})
	if err != nil {
		t.Fatal(err)
	}
	cloud, err := NewCloudClient(CloudConfig{AccessToken: "token", Endpoint: address, Headers: headers})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	calls := map[string]func(){"cloud": func() { _, _ = cloud.Credit.Get(ctx) }}
	for kind, client := range map[string]*Client{"hosted ": hosted, "direct ": direct} {
		calls[kind+"Solana"] = func() { _, _ = client.Solana.RPC.GetSlot(ctx) }
		calls[kind+"Base"] = func() { _, _ = client.Base.RPC.EthChainID(ctx) }
		calls[kind+"Bitcoin"] = func() { _, _ = client.Bitcoin.RPC.GetBlockCount(ctx) }
		calls[kind+"NEAR"] = func() { _, _ = client.Near.RPC.Status(ctx) }
		calls[kind+"TRON"] = func() { _, _ = client.Tron.RPC.EthChainID(ctx) }
		calls[kind+"TRON wallet"] = func() { _, _ = client.Tron.Wallet.GetNowBlock(ctx) }
		calls[kind+"Sui"] = func() { _, _ = client.Sui.GRPC.GetServiceInfo(ctx) }
	}
	calls["account"] = func() { _, _ = hosted.Account.GetTokenBalance(ctx) }
	for name, call := range calls {
		t.Run(name, func(t *testing.T) {
			expectHeaders(t, headersOf(call), map[string][]string{"X-Note": {"a", "b"}, "X-Last": {"c", "d"}})
		})
	}
}

func TestGoAddsNoHeaderOfItsOwnBesideOneOfTheCaller(t *testing.T) {
	address, headersOf := headerServer(t)
	endpoint, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	jar, _ := cookiejar.New(nil)
	jar.SetCookies(endpoint, []*http.Cookie{{Name: "b", Value: "2"}})
	client, err := NewClient(Config{
		APIKey: "key", Endpoint: strings.Replace(address, "http://", "http://name:password@", 1), HTTPClient: &http.Client{Jar: jar},
		Headers: http.Header{
			"User-Agent": nil, "user-agent": {"own"}, "Authorization": {""}, "authorization": {"Bearer own"}, "cookie": {"a=1", "c=3"},
			// The server refuses a request with one of these beside that of net/http.
			"host": {"own.test"}, "content-length": {"1"}, "transfer-encoding": {"own"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	got := headersOf(func() { _, _ = client.Solana.RPC.GetSlot(context.Background()) })
	expectHeaders(t, got, map[string][]string{"User-Agent": {"own"}, "Authorization": {"Bearer own"}, "Cookie": {"a=1; c=3; b=2"}})
}
