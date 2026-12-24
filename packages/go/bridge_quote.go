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

func validateNormalizedBridgeQuote(quote MayanSwiftV2Quote, code BridgeErrorCode) (MayanSwiftV2Quote, bridgeDirection, error) {
	if quote.QuoteKind != "mayan-swift-v2" || quote.ProviderID != "mayan-swift-v2" || quote.QuoteVerification != "provider-signed-not-locally-verified" {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	facts, err := bridgeDirectionFacts(quote.SourceChainID, quote.DestinationChainID, quote.SourceTokenDeploymentID, quote.DestinationTokenDeploymentID)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	if _, err := parsePositiveUint64(quote.AmountIn, code); err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, err
	}
	expected, err := parsePositiveUint64(quote.ExpectedAmountOut, code)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, err
	}
	minimum, err := parsePositiveUint64(quote.MinimumAmountOut, code)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, err
	}
	received, err := parsePositiveUint64(quote.MinimumReceived, code)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, err
	}
	if minimum > expected || received > minimum || quote.SlippageBps > 500 || !isHexSized(quote.QuoteID, 32) || !isHexSized(quote.ProviderSignature, 130) {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	if _, err := parsePositiveUint64(quote.Deadline, code); err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, err
	}
	if quote.SourceSwap.Required != facts.sourceSwapRequired || quote.SourceSwap.InputTokenDeploymentID != facts.sourceTokenDeployment || quote.SourceSwap.IntermediateTokenDeploymentID != facts.sourceUSDCDeployment || quote.SourceSwap.IntermediateTokenAddress != facts.sourceUSDCAddress || quote.SourceSwap.IntermediateTokenStandard != providerWireStandard(facts.sourceChainID) || quote.SourceSwap.IntermediateTokenDecimals != 6 || quote.SourceSwap.ProviderMinimumAmount == "" {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	normalized := cloneBridgeQuote(quote)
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
	if !reflect.DeepEqual(quote.Dependencies, facts.dependencies) || len(quote.RawSignedQuoteJSON) > bridgeMaxRawQuoteBytes || quote.RawSignedQuoteJSON == "" {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	if !reflect.DeepEqual(quote, normalized) {
		return MayanSwiftV2Quote{}, bridgeDirection{}, bridgeError(code)
	}
	return normalized, facts, nil
}

func quoteRequestBody(request MayanSwiftV2QuoteRequest, facts bridgeDirection) string {
	return fmt.Sprintf("{\"fromToken\":%s,\"fromChain\":%s,\"toToken\":%s,\"toChain\":%s,\"amountIn64\":%s,\"slippageBps\":%d,\"swift\":true,\"mctp\":false,\"fastMctp\":false,\"wormhole\":false,\"monoChain\":false,\"gasless\":false,\"fullList\":true,\"guaranteedOutput\":true,\"gasDrop\":0}",
		strconv.Quote(facts.sourceTokenAddress), strconv.Quote(facts.sourceName), strconv.Quote(facts.destinationTokenAddress), strconv.Quote(facts.destinationName), strconv.Quote(request.AmountIn), request.SlippageBps)
}

// QuoteExactInput returns the quotes of the provider for an exact amount of the source token.
// If there is none, the error has the code BridgeQuoteUnavailable.
func (c *MayanSwiftV2BridgeClient) QuoteExactInput(ctx context.Context, request MayanSwiftV2QuoteRequest) ([]MayanSwiftV2Quote, error) {
	facts, err := validateBridgeQuoteRequest(request)
	if err != nil {
		return nil, err
	}
	if !c.isReady() {
		return nil, bridgeError(BridgeInvalidArgument)
	}
	body := quoteRequestBody(request, facts)
	response, err := c.providerJSON(ctx, endpointPath(c.config.get().builderEndpoint, "/quote"), http.MethodPost, body, false, bridgeQuoteOperation)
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
		quote, err := validateProviderQuote(node, response.text, request, facts, c.config.get().quoteValidity, c.clock)
		if err != nil {
			return nil, err
		}
		result = append(result, quote)
	}
	if len(result) == 0 {
		return nil, bridgeError(BridgeQuoteUnavailable)
	}
	for _, quote := range result {
		if err := bridgeQuoteDeadline(quote.Deadline, c.config.get().quoteValidity, c.clock); err != nil {
			return nil, err
		}
	}
	return result, nil
}
