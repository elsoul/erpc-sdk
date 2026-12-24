package erpc

import (
	"context"
	"errors"
	"testing"
)

func TestAQuoteForTheCoinOfAChainNamesTheTokenToPass(t *testing.T) {
	client, err := NewClient(Config{APIKey: "unused"})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	for _, request := range []ExactInputQuoteRequest{
		{ChainID: TokenChainEthereumMainnet, PoolDefinitionID: PoolEthereumUNISWAP_V2_USDC_WETH, InputTokenDeploymentID: TokenEthereumETH, OutputTokenDeploymentID: TokenEthereumUSDC},
		{ChainID: TokenChainAvalancheCMainnet, PoolDefinitionID: PoolAvalancheCLFJ_LEGACY_WAVAX_USDC, InputTokenDeploymentID: TokenAvalancheCUSDC, OutputTokenDeploymentID: TokenAvalancheCAVAX},
	} {
		request.AmountIn = "1"
		_, err := client.Swap.QuoteExactInput(context.Background(), request)
		var failure *SwapQuoteError
		if !errors.As(err, &failure) || failure.Code != SwapQuoteUnsupportedStandard ||
			failure.Error() != "Swap token standard is unsupported; pass WETH for ETH, and WAVAX for AVAX" {
			t.Errorf("%s: error = %#v, %v", request.ChainID, err, err)
		}
	}
}

func TestTheErrorOfAQuoteNamesTheFieldOrTheChainsThatHaveQuotes(t *testing.T) {
	client, err := NewClient(Config{APIKey: "unused", Endpoint: noListener, AvalancheEndpoint: noListener})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	const chains = "Swap chain is unsupported; quotes work on Ethereum and Avalanche C-Chain"
	for _, test := range []struct {
		text   string
		change func(*ExactInputQuoteRequest)
	}{
		// The catalog has no pool of such a chain, so a caller has nothing to pass.
		{chains, func(r *ExactInputQuoteRequest) { *r = ExactInputQuoteRequest{ChainID: TokenChainBaseMainnet} }},
		{chains, func(r *ExactInputQuoteRequest) { r.ChainID = "ethereum" }},
		{"Swap request is invalid: ChainID", func(r *ExactInputQuoteRequest) { *r = ExactInputQuoteRequest{} }},
		{"Swap request is invalid: ChainID", func(r *ExactInputQuoteRequest) { r.ChainID += " " }},
		{"Swap request is invalid: PoolDefinitionID", func(r *ExactInputQuoteRequest) { *r = ExactInputQuoteRequest{ChainID: r.ChainID} }},
		{"Swap request is invalid: PoolDefinitionID", func(r *ExactInputQuoteRequest) { r.PoolDefinitionID = "the pool" }},
		// Of two wrong fields, the error names the first one.
		{"Swap request is invalid: InputTokenDeploymentID", func(r *ExactInputQuoteRequest) { r.InputTokenDeploymentID, r.OutputTokenDeploymentID = "", "" }},
		{"Swap request is invalid: OutputTokenDeploymentID", func(r *ExactInputQuoteRequest) { r.OutputTokenDeploymentID, r.AmountIn = " ", "" }},
		{"Swap request is invalid: AmountIn", func(r *ExactInputQuoteRequest) { r.AmountIn = "" }},
		{"Swap request is invalid: AmountIn", func(r *ExactInputQuoteRequest) {
			r.AmountIn, r.Freshness = "0.5", &SwapFreshness{MaxBlockLag: new(uint64(1025))}
		}},
		{"Swap request is invalid: Freshness.MaxBlockAgeSeconds", func(r *ExactInputQuoteRequest) { r.Freshness = &SwapFreshness{MaxBlockAgeSeconds: new(uint64(86401))} }},
		{"Swap request is invalid: Freshness.MaxBlockLag", func(r *ExactInputQuoteRequest) { r.Freshness = &SwapFreshness{MaxBlockLag: new(uint64(1025))} }},
		{"Swap request is invalid: Freshness.MaxClockSkewSeconds", func(r *ExactInputQuoteRequest) { r.Freshness = &SwapFreshness{MaxClockSkewSeconds: new(uint64(301))} }},
	} {
		request := ExactInputQuoteRequest{
			ChainID: TokenChainEthereumMainnet, PoolDefinitionID: PoolEthereumUNISWAP_V2_USDC_WETH,
			InputTokenDeploymentID: TokenEthereumWETH, OutputTokenDeploymentID: TokenEthereumUSDC, AmountIn: "1",
		}
		test.change(&request)
		code := SwapQuoteInvalidArgument
		if test.text == chains {
			code = SwapQuoteUnsupportedChain
		}
		_, err := client.Swap.QuoteExactInput(context.Background(), request)
		if failure, ok := err.(*SwapQuoteError); !ok || *failure != (SwapQuoteError{Code: code}) || err.Error() != test.text {
			t.Errorf("%+v: error = %#v, %v", request, err, err)
		}
	}
	// An error that a program makes itself has only the message of its code.
	for failure, text := range map[*SwapQuoteError]string{
		nil: "erpc: swap quote failed", {Code: "OTHER"}: "Swap quote failed", {Code: SwapQuoteInvalidArgument}: "Swap request is invalid",
	} {
		if got := failure.Error(); got != text {
			t.Errorf("text of %#v = %q", failure, got)
		}
	}
	// The messages of the codes stay as they are.
	for code, message := range map[SwapQuoteErrorCode]string{
		SwapQuoteInvalidArgument: "Swap request is invalid", SwapQuoteUnsupportedChain: "Swap chain is unsupported",
		SwapQuoteUnsupportedStandard: "Swap token standard is unsupported",
	} {
		if got := SwapQuoteErrorMessage(code); got != message {
			t.Errorf("message of %s = %q", code, got)
		}
	}
}
