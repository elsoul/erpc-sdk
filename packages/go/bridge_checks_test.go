package erpc

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// These tests hold the edges of the checks that the hosted and the local side
// of the bridge share. The fixtures hold what each side does with them.

const goBridgeLocalQuoteID = "0x7cc392912037d3040fc65db5596858a3"

// goCookieJar holds a cookie for every site.
type goCookieJar struct{}

func (goCookieJar) SetCookies(*url.URL, []*http.Cookie) {}
func (goCookieJar) Cookies(*url.URL) []*http.Cookie {
	return []*http.Cookie{{Name: "session", Value: "other"}}
}

// goBridgeCheckClient answers every request with answer, and has a clock that
// stands at one second before the end of the quote that it returns.
func goBridgeCheckClient(t *testing.T, timeout time.Duration, answer roundTripFunc) (*MayanSwiftV2BridgeClient, MayanSwiftV2LocalContext) {
	t.Helper()
	fixture := loadGoLocalFixture(t)
	none := uint64(0)
	client, err := NewMayanSwiftV2BridgeClient(MayanSwiftV2BridgeConfig{
		AllowUnauthenticatedBuild: true, MinimumQuoteValiditySeconds: &none, Timeout: timeout,
		HTTPClient: &http.Client{Transport: answer, Jar: goCookieJar{}},
		LocalBuild: &MayanSwiftV2LocalBuildConfig{EthereumRPC: &RPCEndpointConfig{HTTPURL: "https://node.example"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { client.Close() })
	end := mustLocalFixtureDeadline(t, fixture, goBridgeLocalQuoteID)
	client.clock = func() int64 { return end - 1 }
	return client, MayanSwiftV2LocalContext{
		Quote:              goLocalBaseQuotes(t, fixture)[goBridgeLocalQuoteID],
		SwapperAddress:     "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		DestinationAddress: "HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b",
		OrderNonce:         "0x00112233445566778899aabbccddeeff",
	}
}

func goLocalCase(t *testing.T, fixture goLocalFixture, caseID string) goLocalFixtureCase {
	t.Helper()
	index := slices.IndexFunc(fixture.Cases, func(entry goLocalFixtureCase) bool { return entry.CaseID == caseID })
	if index < 0 {
		t.Fatalf("no case %s", caseID)
	}
	return fixture.Cases[index]
}

func goBridgeAnswer(body io.ReadCloser) (*http.Response, error) {
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: body}, nil
}

func TestABridgeQuoteHasToOutlastItsMargin(t *testing.T) {
	for _, entry := range []struct {
		deadline string
		margin   uint64
		now      int64
		valid    bool
	}{
		{"160", 60, 100, true},
		{"159", 60, 100, false},
		{"100", 0, 100, true},
		{"99", 0, 100, false},
		{"0160", 60, 100, false},
		{"100", 0, -1, false},
		{"18446744073709551615", ^uint64(0), 1, false},
	} {
		err := bridgeQuoteDeadline(entry.deadline, entry.margin, func() int64 { return entry.now })
		if entry.valid && err != nil || !entry.valid && bridgeCode(err) != BridgeQuoteExpired {
			t.Errorf("deadline %s, margin %d, now %d: %v", entry.deadline, entry.margin, entry.now, err)
		}
	}
}

func TestABridgeQuoteThatDiffersFromItsSignedQuoteIsNotSent(t *testing.T) {
	calls := 0
	client, order := goBridgeCheckClient(t, 0, func(*http.Request) (*http.Response, error) {
		calls++
		return goBridgeAnswer(io.NopCloser(strings.NewReader(`{}`)))
	})
	order.Quote.RawSignedQuoteJSON = strings.TrimSpace(order.Quote.RawSignedQuoteJSON)
	build := func(change func(quote *MayanSwiftV2Quote)) BridgeErrorCode {
		quote := cloneBridgeQuote(order.Quote)
		change(&quote)
		_, err := client.BuildUnsigned(context.Background(), MayanSwiftV2BuildRequest{Quote: quote, SwapperAddress: order.SwapperAddress, DestinationAddress: order.DestinationAddress})
		return bridgeCode(err)
	}
	for name, change := range map[string]func(quote *MayanSwiftV2Quote){
		"expected amount":     func(quote *MayanSwiftV2Quote) { quote.ExpectedAmountOut += "0" },
		"minimum received":    func(quote *MayanSwiftV2Quote) { quote.MinimumReceived = "1" },
		"deadline":            func(quote *MayanSwiftV2Quote) { quote.Deadline += "0" },
		"quote ID":            func(quote *MayanSwiftV2Quote) { quote.QuoteID = "0x" + strings.Repeat("0", 32) },
		"signature":           func(quote *MayanSwiftV2Quote) { quote.ProviderSignature = "0x" + strings.Repeat("0", 130) },
		"middle minimum":      func(quote *MayanSwiftV2Quote) { quote.SourceSwap.ProviderMinimumAmount += "0" },
		"bytes after the end": func(quote *MayanSwiftV2Quote) { quote.RawSignedQuoteJSON += " " },
	} {
		if code := build(change); code != BridgeQuoteMismatch || calls != 0 {
			t.Errorf("%s: code %q after %d requests", name, code, calls)
		}
	}
	if code := build(func(*MayanSwiftV2Quote) {}); code != BridgeBuildInvalid || calls != 1 {
		t.Errorf("the signed quote: code %q after %d requests", code, calls)
	}
	now := client.clock() + 2
	client.clock = func() int64 { return now }
	if code := build(func(*MayanSwiftV2Quote) {}); code != BridgeQuoteExpired || calls != 1 {
		t.Errorf("the signed quote after its end: code %q after %d requests", code, calls)
	}
}

func TestALocalOrderIsRefusedWithTheCodeOfItsStep(t *testing.T) {
	client, order := goBridgeCheckClient(t, 0, nil)
	quote, facts, parsed, err := localValidateRouteQuote(order.Quote, 0, client.clock)
	if err != nil {
		t.Fatal(err)
	}
	order.Quote = quote
	quote.RawSignedQuoteJSON = " " + quote.RawSignedQuoteJSON
	if _, _, _, err := localValidateRouteQuote(quote, 0, client.clock); bridgeCode(err) != BridgeLocalPlanInvalid {
		t.Errorf("a space before the signed quote: %v", err)
	}
	for name, change := range map[string]func(order *MayanSwiftV2LocalContext){
		"":                          func(*MayanSwiftV2LocalContext) {},
		"a longer nonce":            func(order *MayanSwiftV2LocalContext) { order.OrderNonce += "00" },
		"a nonce without 0x":        func(order *MayanSwiftV2LocalContext) { order.OrderNonce = "00112233445566778899aabbccddeeff" },
		"a nonce in capitals":       func(order *MayanSwiftV2LocalContext) { order.OrderNonce = "0x00112233445566778899AABBCCDDEEFF" },
		"an address of Solana":      func(order *MayanSwiftV2LocalContext) { order.SwapperAddress = order.DestinationAddress },
		"an address of Ethereum":    func(order *MayanSwiftV2LocalContext) { order.DestinationAddress = order.SwapperAddress },
		"a minimum that is rounded": func(order *MayanSwiftV2LocalContext) { order.Quote.MinimumAmountOut = "18446744073709551615" },
	} {
		for _, code := range []BridgeErrorCode{BridgeLocalPlanInvalid, BridgeLocalBuildInvalid} {
			changed, want := order, code
			change(&changed)
			if name == "" {
				want = ""
			}
			if _, err := localReadOrder(changed, facts, parsed, 0, client.clock, code); bridgeCode(err) != want {
				t.Errorf("%s: %v, want %q", name, err, want)
			}
		}
	}
}

func TestABridgeClientWithoutItsConstructorRefusesEveryCall(t *testing.T) {
	quote, order := bridgeInput(t, "prepare-eurc-ethereum-to-solana")
	status := MayanSwiftV2StatusRequest{SourceChainID: "eip155:1", SourceTransactionHash: "0x" + strings.Repeat("1", 64)}
	build := MayanSwiftV2BuildRequest{Quote: order.Quote, SwapperAddress: order.SwapperAddress, DestinationAddress: order.DestinationAddress}
	local := MayanSwiftV2LocalBuildRequest{Quote: order.Quote, SwapperAddress: order.SwapperAddress, DestinationAddress: order.DestinationAddress, OrderNonce: order.OrderNonce}
	ctx := context.Background()
	for _, client := range []*MayanSwiftV2BridgeClient{nil, {}} {
		for _, call := range []struct {
			name string
			code BridgeErrorCode
			run  func() error
		}{
			{"QuoteExactInput", BridgeInvalidArgument, func() error { _, err := client.QuoteExactInput(ctx, quote); return err }},
			{"BuildUnsigned", BridgeInvalidArgument, func() error { _, err := client.BuildUnsigned(ctx, build); return err }},
			{"GetStatus", BridgeInvalidArgument, func() error { _, err := client.GetStatus(ctx, status); return err }},
			{"PrepareSourceSwap", BridgeLocalPlanInvalid, func() error { _, err := client.PrepareSourceSwap(ctx, order); return err }},
			{"BuildLocalUnsigned", BridgeLocalBuildInvalid, func() error { _, err := client.BuildLocalUnsigned(ctx, local); return err }},
			{"Close", "", func() error { return client.Close() }},
		} {
			if err := call.run(); bridgeCode(err) != call.code {
				t.Errorf("%s of %v: %v", call.name, client, err)
			}
		}
		if text := client.String() + client.GoString() + client.BuilderEndpoint() + client.ExplorerEndpoint(); strings.Contains(text, "http") {
			t.Errorf("text = %s", text)
		}
	}
}

func TestALocalPlanSpellsAnEthereumAddressInLowerCase(t *testing.T) {
	fixture := loadGoLocalFixture(t)
	quotes := goLocalBaseQuotes(t, fixture)
	for caseID, field := range map[string]string{"prepare-usdc-ethereum-to-solana": "swapperAddress", "prepare-usdc-solana-to-ethereum": "destinationAddress"} {
		entry := goLocalCase(t, fixture, caseID)
		want, _, _ := goLocalRunCase(t, fixture, entry, quotes, nil)
		entry.Context = maps.Clone(entry.Context)
		entry.Context[field] = "0x" + strings.ToUpper(entry.Context[field].(string)[2:])
		if got, _, _ := goLocalRunCase(t, fixture, entry, quotes, nil); want["kind"] != "success" || !reflect.DeepEqual(got, want) {
			t.Errorf("%s: got %v, want %v", field, got, want)
		}
	}
}

// The shared cases change some of the values that a swap provider returns. This
// test changes the others, one at a time.
func TestALocalPlanIsRefusedWhenItsSwapIsNotTheOneOfTheQuote(t *testing.T) {
	fixture := loadGoLocalFixture(t)
	quotes := goLocalBaseQuotes(t, fixture)
	refuse := func(caseID, name, path string, value any) {
		t.Helper()
		entry := goLocalCase(t, fixture, caseID)
		entry.Mutation = map[string]any{"kind": "source-swap-response-set", "path": path, "value": value}
		if outcome, _, _ := goLocalRunCase(t, fixture, entry, quotes, nil); outcome["code"] != string(BridgeLocalPlanInvalid) {
			t.Errorf("%s: %v", name, outcome)
		}
	}
	refuse("prepare-eurc-ethereum-to-solana", "unknown field beside the router", "extra", true)

	mock := fixture.SourceSwapMocks[slices.IndexFunc(fixture.SourceSwapMocks, func(mock goLocalMock) bool { return mock.MockID == "source-swap-eurc-solana-to-ethereum" })]
	var answer struct {
		SwapInstruction struct{ Data []byte }
		QuoteResponse   struct{ Raw struct{ RoutePlan []any } }
	}
	if err := json.Unmarshal([]byte(*mock.Response.Body), &answer); err != nil {
		t.Fatal(err)
	}
	data := func(offset int, value ...byte) []byte {
		return slices.Replace(slices.Clone(answer.SwapInstruction.Data), offset, offset+len(value), value...)
	}
	step := answer.QuoteResponse.Raw.RoutePlan[0]
	const info, other = "quoteResponse.raw.routePlan[0].swapInfo.", "11111111111111111111111111111111"
	for _, change := range []struct {
		name, path string
		value      any
	}{
		{"input of the quote", "quoteResponse.inputMint", other},
		{"output of the quote", "quoteResponse.outputMint", other},
		{"input of the raw quote", "quoteResponse.raw.inputMint", other},
		{"output of the raw quote", "quoteResponse.raw.outputMint", other},
		{"input of the step", info + "inputMint", other},
		{"output of the step", info + "outputMint", other},
		{"pool of the step", info + "ammKey", other},
		{"less than the minimum", info + "outAmount", "1"},
		{"two steps", "quoteResponse.raw.routePlan", []any{step, step}},
		{"another instruction", "swapInstruction.data", data(0, 0)},
		{"input of the instruction", "swapInstruction.data", data(8, 1)},
		{"output of the instruction", "swapInstruction.data", data(16, 1, 0, 0, 0, 0, 0, 0, 0)},
		{"slippage above 100 %", "swapInstruction.data", data(24, 0xff, 0xff)},
		{"fee of the provider", "swapInstruction.data", data(26, 1)},
		{"route of the instruction", "swapInstruction.data", data(39, 0)},
		{"unknown field of an instruction", "swapInstruction.extra", true},
		{"unknown field of an account", "swapInstruction.accounts[0].extra", true},
		{"compute units", "computeBudgetInstructions[0].data", []byte{2, 0xc1, 0x5c, 0x15, 0}},
		{"compute price", "computeBudgetInstructions[1].data", []byte{3, 0xa1, 0x86, 1, 0, 0, 0, 0, 0}},
		{"lookup table", "addressLookupTableAddresses[0]", "0"},
		{"token ledger", "tokenLedgerInstruction", map[string]any{}},
		{"clean-up", "cleanupInstruction", map[string]any{}},
		{"other instructions", "otherInstructions", []any{map[string]any{}}},
		{"failed simulation", "simulationError", "failed"},
		{"a second transaction", "separateSwapTx", true},
		{"a tip", "jito", true},
	} {
		refuse("prepare-eurc-solana-to-ethereum", change.name, change.path, change.value)
	}
}

func TestAnAddressWithALetterThatIsNoDigitIsNotSent(t *testing.T) {
	client, order := goBridgeCheckClient(t, 0, func(*http.Request) (*http.Response, error) { return nil, errors.New("not reached") })
	order.Quote.RawSignedQuoteJSON = strings.TrimSpace(order.Quote.RawSignedQuoteJSON)
	for _, letter := range []string{"g", "š"} { // The low byte of the second one is that of "a".
		swapper := "0x" + letter + strings.Repeat("a", 40-len(letter))
		_, err := client.BuildUnsigned(context.Background(), MayanSwiftV2BuildRequest{Quote: order.Quote, SwapperAddress: swapper, DestinationAddress: order.DestinationAddress})
		if bridgeCode(err) != BridgeInvalidArgument {
			t.Errorf("%s: %v", swapper, err)
		}
	}
}

func TestAStatusIsAskedForAWholeTransactionHash(t *testing.T) {
	client, order := goBridgeCheckClient(t, 0, func(*http.Request) (*http.Response, error) { return nil, errors.New("not reached") })
	for chain, address := range map[string]string{bridgeEthereumChainID: order.SwapperAddress, bridgeSolanaChainID: order.DestinationAddress} {
		if _, err := client.GetStatus(context.Background(), MayanSwiftV2StatusRequest{SourceChainID: chain, SourceTransactionHash: address}); bridgeCode(err) != BridgeInvalidArgument {
			t.Errorf("%s: %v", address, err)
		}
	}
}

func TestABridgeProviderOutsideThisComputerIsAskedOverHTTPS(t *testing.T) {
	for endpoint, valid := range map[string]bool{
		"https://provider.example": true, "http://localhost:8080": true, "http://127.0.0.1:8080": true, "http://[::1]:8080": true,
		"http://provider.example": false, "http://localhost.example": false, "ws://provider.example": false, "ws://localhost:8080": false,
	} {
		_, provider := normalizeProviderEndpoint(endpoint, "")
		_, swap := localEndpointURL(endpoint)
		if (provider == nil) != valid || (swap == nil) != valid {
			t.Errorf("%s: provider %v, source swap %v", endpoint, provider, swap)
		}
	}
}

func TestAHostedBridgeCallSaysWhatStoppedIt(t *testing.T) {
	request := goBridgeQuoteRequest(t, loadGoBridgeFixture(t).Cases[0].Request)
	for name, entry := range map[string]struct {
		timeout, deadline time.Duration
		want              BridgeErrorCode
	}{
		"the timeout of the client":  {5 * time.Millisecond, time.Minute, BridgeTimeout},
		"the deadline of the caller": {time.Minute, 5 * time.Millisecond, BridgeAborted},
	} {
		client, _ := goBridgeCheckClient(t, entry.timeout, func(request *http.Request) (*http.Response, error) {
			return goBridgeAnswer(&goLocalStreamBody{ctx: request.Context(), chunks: [][]byte{[]byte("{")}, waitAfter: true, closed: make(chan struct{})})
		})
		ctx, cancel := context.WithTimeout(context.Background(), entry.deadline)
		if _, err := client.QuoteExactInput(ctx, request); bridgeCode(err) != entry.want {
			t.Errorf("%s: %v, want %s", name, err, entry.want)
		}
		cancel()
	}
}

func TestABridgeClientFollowsNoRedirectAndSendsNoCookie(t *testing.T) {
	calls := 0
	client, _ := goBridgeCheckClient(t, 0, func(request *http.Request) (*http.Response, error) {
		calls++
		if cookies := request.Header["Cookie"]; cookies != nil {
			t.Errorf("sent the cookies %q", cookies)
		}
		return &http.Response{StatusCode: http.StatusFound, Header: http.Header{"Location": {"https://other.example/"}}, Body: http.NoBody}, nil
	})
	_, err := client.QuoteExactInput(context.Background(), goBridgeQuoteRequest(t, loadGoBridgeFixture(t).Cases[0].Request))
	if bridgeCode(err) != BridgeProviderTransport || calls != 1 {
		t.Errorf("error %v after %d requests", err, calls)
	}
}

func TestASourceRPCAnswerIsAResultOrAnError(t *testing.T) {
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	for _, entry := range []struct {
		ctx  context.Context
		body string
		err  error
		want BridgeErrorCode
	}{
		{body: `{"jsonrpc":"2.0","id":1,"result":null}`},
		{body: `{"jsonrpc":"2.0","id":1,"result":1,"error":null}`},
		{body: `{"jsonrpc":"2.0","id":1,"result":1,"error":{}}`, want: BridgeSourceRPCInvalidResponse},
		{body: `{"jsonrpc":"2.0","id":1}`, want: BridgeSourceRPCInvalidResponse},
		{body: `{"jsonrpc":"2.0","id":"1","result":1}`, want: BridgeSourceRPCInvalidResponse},
		{body: `[]`, want: BridgeSourceRPCInvalidResponse},
		{err: errors.New("refused"), want: BridgeSourceRPCTransport},
		{err: bridgeError(BridgeStatusNotFound), want: BridgeStatusNotFound},
		{ctx: canceled, err: errors.New("refused"), want: BridgeAborted},
	} {
		client, _ := goBridgeCheckClient(t, 0, func(*http.Request) (*http.Response, error) {
			if entry.err != nil {
				return nil, entry.err
			}
			return goBridgeAnswer(io.NopCloser(strings.NewReader(entry.body)))
		})
		runtime := &mayanSwiftV2LocalRuntime{client: client}
		config, err := localRPCConfigFor(runtime, bridgeDirection{sourceChainID: bridgeEthereumChainID})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := localRPCRequest(entry.ctx, runtime, config, "eth_chainId", "[]"); bridgeCode(err) != entry.want {
			t.Errorf("%s %v: %v, want %q", entry.body, entry.err, err, entry.want)
		}
	}
	if _, _, err := localReadObject(context.Background(), &http.Response{Body: io.NopCloser(strings.NewReader(`[]`))}, BridgeProviderTransport, BridgeProviderInvalidResponse); bridgeCode(err) != BridgeProviderInvalidResponse {
		t.Errorf("a list in place of an object: %v", err)
	}
	root, err := parseBridgeJSON(`{"list":[],"object":{},"null":null}`)
	if err != nil {
		t.Fatal(err)
	}
	for key, want := range map[string]bool{"list": true, "object": false, "null": false, "missing": false} {
		if _, err := localInstructionsFromNode(root, key); (err == nil) != want {
			t.Errorf("instructions under %s: %v", key, err)
		}
	}
}

// The hash of a plan covers an empty list of lookup tables, not a missing one.
func TestAPlanHashNamesItsEmptyLookupTables(t *testing.T) {
	encoded, err := json.Marshal(localSourceSwapPlanProjection(MayanSwiftV2LocalSourceSwapPlan{Kind: "solana-jupiter-v6"}))
	if want := `{"addressLookupTableAddresses":[],"instructions":[],"kind":"solana-jupiter-v6","rawResponseSha256":""}`; err != nil || string(encoded) != want {
		t.Errorf("plan = %s, %v, want %s", encoded, err, want)
	}
}
