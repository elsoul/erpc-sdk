package erpc

// Quotes in the SDK's own shape, and the call that asks for one.

import (
	"context"
	"fmt"
	"net/http"
	"reflect"
	"strconv"
	"strings"
)

func cloneBridgeQuote(quote MayanSwiftV2Quote) MayanSwiftV2Quote {
	quote.Dependencies = append([]string(nil), quote.Dependencies...)
	if quote.SourceSwap.RouterKind != nil {
		quote.SourceSwap.RouterKind = bridgeOptionalString(*quote.SourceSwap.RouterKind)
	}
	if quote.SourceSwap.RouterAddress != nil {
		quote.SourceSwap.RouterAddress = bridgeOptionalString(*quote.SourceSwap.RouterAddress)
	}
	return quote
}

func bridgeQuoteEqual(left, right MayanSwiftV2Quote) bool {
	return reflect.DeepEqual(left, right)
}

func validateNormalizedBridgeQuote(quote MayanSwiftV2Quote, code BridgeErrorCode) (MayanSwiftV2Quote, bridgeDirection, error) {
	if quote.QuoteKind != "mayan-swift-v2" || quote.ProviderID != "mayan-swift-v2" || quote.QuoteVerification != "provider-signed-not-locally-verified" {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	facts, err := bridgeDirectionFacts(quote.SourceChainID, quote.DestinationChainID, quote.SourceTokenDeploymentID, quote.DestinationTokenDeploymentID)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	amount, err := normalizePositiveUint64(quote.AmountIn, code)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, err
	}
	expected, err := normalizePositiveUint64(quote.ExpectedAmountOut, code)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, err
	}
	minimum, err := normalizePositiveUint64(quote.MinimumAmountOut, code)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, err
	}
	received, err := normalizePositiveUint64(quote.MinimumReceived, code)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, err
	}
	parseU64 := func(value string) uint64 { parsed, _ := strconv.ParseUint(value, 10, 64); return parsed }
	if parseU64(minimum) > parseU64(expected) || parseU64(received) > parseU64(minimum) || quote.SlippageBps > 500 || !isHexSized(quote.QuoteID, 32) || !isHexSized(quote.ProviderSignature, 130) {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	deadline, err := normalizePositiveUint64(quote.Deadline, code)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, err
	}
	wantedInputDeployment := facts.sourceTokenDeployment
	if facts.asset == "usdc" {
		wantedInputDeployment = facts.sourceUSDCDeployment
	}
	if quote.SourceSwap.Required != facts.sourceSwapRequired || quote.SourceSwap.InputTokenDeploymentID != wantedInputDeployment || quote.SourceSwap.IntermediateTokenDeploymentID != facts.sourceUSDCDeployment || quote.SourceSwap.IntermediateTokenAddress != facts.sourceUSDCAddress || quote.SourceSwap.IntermediateTokenStandard != providerWireStandard(facts) || quote.SourceSwap.IntermediateTokenDecimals != 6 || quote.SourceSwap.ProviderMinimumAmount == "" {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	normalized := cloneBridgeQuote(quote)
	normalized.AmountIn, normalized.ExpectedAmountOut, normalized.MinimumAmountOut, normalized.MinimumReceived, normalized.Deadline = amount, expected, minimum, received, deadline
	normalized.QuoteID, normalized.ProviderSignature = strings.ToLower(quote.QuoteID), strings.ToLower(quote.ProviderSignature)
	if facts.asset == "usdc" {
		if quote.SourceSwap.RouterKind != nil || quote.SourceSwap.RouterAddress != nil {
			return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
		}
	} else if facts.sourceChainID == bridgeEthereumChainID {
		if quote.SourceSwap.RouterKind == nil || *quote.SourceSwap.RouterKind != "provider-selected-evm" || quote.SourceSwap.RouterAddress == nil || !isEVMAddress(*quote.SourceSwap.RouterAddress) || bridgeIsZeroEVMAddress(*quote.SourceSwap.RouterAddress) {
			return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
		}
		normalized.SourceSwap.RouterAddress = bridgeOptionalString(strings.ToLower(*quote.SourceSwap.RouterAddress))
	} else if quote.SourceSwap.RouterKind == nil || *quote.SourceSwap.RouterKind != "jupiter-v6" || quote.SourceSwap.RouterAddress == nil || *quote.SourceSwap.RouterAddress != bridgeSolanaJupiterV6 {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	wantedDependencies := append([]string(nil), facts.dependencies...)
	if !reflect.DeepEqual(quote.Dependencies, wantedDependencies) || len(quote.RawSignedQuoteJSON) > bridgeMaxRawQuoteBytes || quote.RawSignedQuoteJSON == "" {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	if !bridgeQuoteEqual(quote, normalized) {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	return normalized, facts, nil
}

func quoteRequestBody(request MayanSwiftV2QuoteRequest, facts bridgeDirection) string {
	return fmt.Sprintf("{\"fromToken\":%s,\"fromChain\":%s,\"toToken\":%s,\"toChain\":%s,\"amountIn64\":%s,\"slippageBps\":%d,\"swift\":true,\"mctp\":false,\"fastMctp\":false,\"wormhole\":false,\"monoChain\":false,\"gasless\":false,\"fullList\":true,\"guaranteedOutput\":true,\"gasDrop\":0}",
		strconv.Quote(facts.sourceTokenAddress), strconv.Quote(facts.sourceName), strconv.Quote(facts.destinationTokenAddress), strconv.Quote(facts.destinationName), strconv.Quote(request.AmountIn), request.SlippageBps)
}

func (c *MayanSwiftV2BridgeClient) QuoteExactInput(ctx context.Context, request MayanSwiftV2QuoteRequest) ([]MayanSwiftV2Quote, error) {
	normalizedRequest, facts, err := validateBridgeQuoteRequest(request)
	if err != nil {
		return nil, err
	}
	body := quoteRequestBody(normalizedRequest, facts)
	response, err := c.providerJSON(ctx, bridgeEndpointPath(c.config.get().builderEndpoint, "/quote"), http.MethodPost, body, false, bridgeQuoteOperation)
	if err != nil {
		return nil, err
	}
	if response.root.objectEntries == nil {
		return nil, bridgeError(BridgeProviderInvalidResponse)
	}
	success, ok := bridgeObjectValue(response.root, "success")
	if !ok || success != true {
		return nil, bridgeError(BridgeProviderInvalidResponse)
	}
	quotesNode, err := bridgeRequiredNode(response.root, "quotes")
	if err != nil || quotesNode.arrayItems == nil || len(quotesNode.arrayItems) > bridgeMaxQuotes {
		return nil, bridgeError(BridgeProviderInvalidResponse)
	}
	result := make([]MayanSwiftV2Quote, 0)
	for _, node := range quotesNode.arrayItems {
		if node == nil || node.objectEntries == nil {
			continue
		}
		typ, typOK := bridgeObjectValue(node, "type")
		version, versionOK := bridgeObjectValue(node, "swiftVersion")
		gasless, gaslessOK := bridgeObjectValue(node, "gasless")
		if typ != "SWIFT" || version != "V2" || gasless != false || !typOK || !versionOK || !gaslessOK {
			continue
		}
		validated, validateErr := validateProviderQuote(node, response.text, normalizedRequest, facts, c.config.get(), c.clock)
		if validateErr != nil {
			return nil, validateErr
		}
		result = append(result, cloneBridgeQuote(validated.quote))
	}
	if len(result) == 0 {
		return nil, bridgeError(BridgeQuoteUnavailable)
	}
	for _, quote := range result {
		deadline, _, parseErr := normalizeCanonicalUint64(quote.Deadline, BridgeProviderInvalidResponse)
		if parseErr != nil {
			return nil, parseErr
		}
		deadlineValue, _ := strconv.ParseUint(deadline, 10, 64)
		if deadlineErr := bridgeQuoteDeadline(deadlineValue, c.config.get().quoteValidity, c.clock); deadlineErr != nil {
			return nil, deadlineErr
		}
	}
	return result, nil
}
