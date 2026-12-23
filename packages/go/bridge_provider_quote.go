package erpc

// Reading and checking a quote as the provider returned it.

import (
	"encoding/json"
	"math"
	"reflect"
	"strconv"
	"strings"
)

func bridgeRequiredNode(node *bridgeJSONNode, key string) (*bridgeJSONNode, error) {
	child, ok := bridgeObjectNode(node, key)
	if !ok {
		return nil, bridgeError(BridgeProviderInvalidResponse)
	}
	return child, nil
}

func bridgeProviderString(node *bridgeJSONNode, key string, allowEmpty bool) (string, error) {
	child, err := bridgeRequiredNode(node, key)
	if err != nil {
		return "", err
	}
	value, ok := child.value.(string)
	if !ok || (!allowEmpty && value == "") {
		return "", bridgeError(BridgeProviderInvalidResponse)
	}
	return value, nil
}

func bridgeProviderBool(node *bridgeJSONNode, key string) (bool, error) {
	child, err := bridgeRequiredNode(node, key)
	if err != nil {
		return false, err
	}
	value, ok := child.value.(bool)
	if !ok {
		return false, bridgeError(BridgeProviderInvalidResponse)
	}
	return value, nil
}

func bridgeProviderNumber(node *bridgeJSONNode, key string) (float64, error) {
	child, err := bridgeRequiredNode(node, key)
	if err != nil {
		return 0, err
	}
	number, ok := child.value.(json.Number)
	if !ok {
		return 0, bridgeError(BridgeProviderInvalidResponse)
	}
	value, parseErr := strconv.ParseFloat(number.String(), 64)
	if parseErr != nil || math.IsNaN(value) || math.IsInf(value, 0) {
		return 0, bridgeError(BridgeProviderInvalidResponse)
	}
	return value, nil
}

// bridgeIsZeroNumber reports whether a provider sent zero, as a number or as
// "0".
func bridgeIsZeroNumber(value any) bool {
	switch typed := value.(type) {
	case json.Number:
		parsed, err := strconv.ParseFloat(typed.String(), 64)
		return err == nil && parsed == 0
	case string:
		return typed == "0"
	default:
		return false
	}
}

func bridgeProviderInteger(node *bridgeJSONNode, key string) (int64, error) {
	value, err := bridgeProviderNumber(node, key)
	const maxSafeInteger = float64(1<<53 - 1)
	if err != nil || math.Trunc(value) != value || value < math.MinInt64 || value > math.MaxInt64 || value < -maxSafeInteger || value > maxSafeInteger {
		return 0, bridgeError(BridgeProviderInvalidResponse)
	}
	return int64(value), nil
}

func bridgeProviderAddress(node *bridgeJSONNode, key, expected string) (string, error) {
	value, err := bridgeProviderString(node, key, false)
	if err != nil {
		return "", err
	}
	if !providerAddressEquals(value, expected) {
		return "", bridgeError(BridgeProviderInvalidResponse)
	}
	if isEVMAddress(value) {
		return strings.ToLower(value), nil
	}
	return value, nil
}

// bridgeProviderUint64 reads a positive integer that the provider sends as a
// string.
func bridgeProviderUint64(node *bridgeJSONNode, key string) (string, uint64, error) {
	value, err := bridgeProviderString(node, key, false)
	if err != nil {
		return "", 0, err
	}
	parsed, err := parsePositiveUint64(value, BridgeProviderInvalidResponse)
	return value, parsed, err
}

func bridgeProviderToken(node *bridgeJSONNode, expectedAddress, expectedStandard string, expectedChainID, expectedWormholeID int, expectedMint, expectedName string) error {
	if node == nil || node.objectEntries == nil {
		return bridgeError(BridgeProviderInvalidResponse)
	}
	contract, err := bridgeProviderString(node, "contract", false)
	if err != nil || !providerAddressEquals(contract, expectedAddress) {
		return bridgeError(BridgeProviderInvalidResponse)
	}
	mint, err := bridgeProviderString(node, "mint", true)
	if err != nil || mint != expectedMint {
		return bridgeError(BridgeProviderInvalidResponse)
	}
	realOrigin, err := bridgeProviderString(node, "realOriginContractAddress", false)
	if err != nil || !providerAddressEquals(realOrigin, expectedAddress) {
		return bridgeError(BridgeProviderInvalidResponse)
	}
	name, err := bridgeProviderString(node, "name", false)
	if err != nil || name != expectedName {
		return bridgeError(BridgeProviderInvalidResponse)
	}
	standard, err := bridgeProviderString(node, "standard", false)
	if err != nil || standard != expectedStandard {
		return bridgeError(BridgeProviderInvalidResponse)
	}
	chainID, err := bridgeProviderInteger(node, "chainId")
	if err != nil || chainID != int64(expectedChainID) {
		return bridgeError(BridgeProviderInvalidResponse)
	}
	wormholeID, err := bridgeProviderInteger(node, "wChainId")
	if err != nil || wormholeID != int64(expectedWormholeID) {
		return bridgeError(BridgeProviderInvalidResponse)
	}
	realOriginID, err := bridgeProviderInteger(node, "realOriginChainId")
	if err != nil || realOriginID != int64(expectedWormholeID) {
		return bridgeError(BridgeProviderInvalidResponse)
	}
	decimals, err := bridgeProviderInteger(node, "decimals")
	if err != nil || decimals != 6 {
		return bridgeError(BridgeProviderInvalidResponse)
	}
	return nil
}

// bridgeProviderTokens checks both tokens of a provider quote, and returns the
// source token.
func bridgeProviderTokens(quote *bridgeJSONNode, facts bridgeDirection) (*bridgeJSONNode, error) {
	fromToken, err := bridgeRequiredNode(quote, "fromToken")
	if err != nil {
		return nil, err
	}
	toToken, err := bridgeRequiredNode(quote, "toToken")
	if err != nil {
		return nil, err
	}
	if err := bridgeProviderToken(fromToken, facts.sourceTokenAddress, providerWireStandard(facts.sourceChainID), facts.sourceProviderChainID, facts.sourceWormholeChainID, facts.sourceTokenMint, facts.sourceTokenName); err != nil {
		return nil, err
	}
	if err := bridgeProviderToken(toToken, facts.destinationTokenAddress, providerWireStandard(facts.destinationChainID), facts.destinationProviderChainID, facts.destinationWormholeChainID, facts.destinationTokenMint, facts.destinationTokenName); err != nil {
		return nil, err
	}
	return fromToken, nil
}

// bridgeQuoteDeadline refuses a quote that ends in less than margin seconds.
func bridgeQuoteDeadline(deadline string, margin uint64, clock func() int64) error {
	end, err := parseCanonicalUint64(deadline, BridgeQuoteExpired)
	if err != nil {
		return err
	}
	now := clock()
	if now < 0 || margin > ^uint64(0)-uint64(now) || end < uint64(now)+margin {
		return bridgeError(BridgeQuoteExpired)
	}
	return nil
}

func validateProviderQuote(node *bridgeJSONNode, body string, request MayanSwiftV2QuoteRequest, facts bridgeDirection, quoteValidity uint64, clock func() int64) (MayanSwiftV2Quote, error) {
	if node == nil || node.objectEntries == nil {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	raw := body[node.start:node.end]
	if len(raw) > bridgeMaxRawQuoteBytes {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	typ, err := bridgeProviderString(node, "type", false)
	if err != nil || typ != "SWIFT" {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	version, err := bridgeProviderString(node, "swiftVersion", false)
	if err != nil || version != "V2" {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	gasless, err := bridgeProviderBool(node, "gasless")
	if err != nil || gasless {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	fromChain, err := bridgeProviderString(node, "fromChain", false)
	if err != nil || fromChain != facts.sourceName {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	toChain, err := bridgeProviderString(node, "toChain", false)
	if err != nil || toChain != facts.destinationName {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	slippage, err := bridgeProviderInteger(node, "slippageBps")
	if err != nil || slippage < 0 || slippage > 500 || uint64(slippage) != request.SlippageBps {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	onlyBridging, err := bridgeProviderBool(node, "onlyBridging")
	if err != nil || onlyBridging {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	effective, _, err := bridgeProviderUint64(node, "effectiveAmountIn64")
	if err != nil || effective != request.AmountIn {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	expected, expectedValue, err := bridgeProviderUint64(node, "expectedAmountOutBaseUnits")
	if err != nil {
		return MayanSwiftV2Quote{}, err
	}
	minimum, minimumValue, err := bridgeProviderUint64(node, "minAmountOutBaseUnits")
	if err != nil {
		return MayanSwiftV2Quote{}, err
	}
	received, receivedValue, err := bridgeProviderUint64(node, "minReceivedBaseUnits")
	if err != nil || minimumValue > expectedValue || receivedValue > minimumValue {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	deadline, _, err := bridgeProviderUint64(node, "deadline64")
	if err != nil {
		return MayanSwiftV2Quote{}, err
	}
	if err := bridgeQuoteDeadline(deadline, quoteValidity, clock); err != nil {
		return MayanSwiftV2Quote{}, err
	}
	if _, err := bridgeProviderTokens(node, facts); err != nil {
		return MayanSwiftV2Quote{}, err
	}
	if _, err := bridgeProviderAddress(node, "swiftInputContract", facts.sourceUSDCAddress); err != nil {
		return MayanSwiftV2Quote{}, err
	}
	inputStandard, err := bridgeProviderString(node, "swiftInputContractStandard", false)
	if err != nil || inputStandard != providerWireStandard(facts.sourceChainID) {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	inputDecimals, err := bridgeProviderInteger(node, "swiftInputDecimals")
	if err != nil || inputDecimals != 6 {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	if _, err := bridgeProviderAddress(node, "swiftMayanContract", facts.swiftContract); err != nil {
		return MayanSwiftV2Quote{}, err
	}
	middle, err := bridgeProviderNumber(node, "minMiddleAmount")
	if err != nil || middle <= 0 {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	var routerAddress, routerKind *string
	if facts.asset == "usdc" {
		if value, present := bridgeObjectValue(node, "evmSwapRouterAddress"); present && value != nil {
			return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
		}
	} else if facts.sourceChainID == bridgeEthereumChainID {
		providerRouter, routerErr := bridgeProviderString(node, "evmSwapRouterAddress", false)
		if routerErr != nil {
			return MayanSwiftV2Quote{}, routerErr
		}
		normalizedRouter, routerErr := normalizeEVMAddress(providerRouter, BridgeProviderInvalidResponse)
		if routerErr != nil {
			return MayanSwiftV2Quote{}, routerErr
		}
		routerAddress = bridgeOptionalString(normalizedRouter)
		routerKind = bridgeOptionalString("provider-selected-evm")
	} else {
		routerAddress = bridgeOptionalString(bridgeSolanaJupiterV6)
		routerKind = bridgeOptionalString("jupiter-v6")
		if value, present := bridgeObjectValue(node, "evmSwapRouterAddress"); present && value != nil {
			return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
		}
	}
	quoteID, err := bridgeProviderString(node, "quoteId", false)
	if err != nil || !isHexSized(quoteID, 32) {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	signature, err := bridgeProviderString(node, "signature", false)
	if err != nil || !isHexSized(signature, 130) {
		return MayanSwiftV2Quote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	return MayanSwiftV2Quote{
		QuoteKind: "mayan-swift-v2", ProviderID: "mayan-swift-v2",
		SourceChainID: request.SourceChainID, DestinationChainID: request.DestinationChainID,
		SourceTokenDeploymentID: request.SourceTokenDeploymentID, DestinationTokenDeploymentID: request.DestinationTokenDeploymentID,
		AmountIn: effective, ExpectedAmountOut: expected, MinimumAmountOut: minimum, MinimumReceived: received,
		Deadline: deadline, SlippageBps: uint64(slippage), QuoteID: strings.ToLower(quoteID), ProviderSignature: strings.ToLower(signature),
		SourceSwap: MayanSwiftV2SourceSwap{
			Required: facts.sourceSwapRequired, InputTokenDeploymentID: facts.sourceTokenDeployment,
			IntermediateTokenDeploymentID: facts.sourceUSDCDeployment, IntermediateTokenAddress: facts.sourceUSDCAddress,
			IntermediateTokenStandard: providerWireStandard(facts.sourceChainID), IntermediateTokenDecimals: 6,
			ProviderMinimumAmount: node.objectEntries["minMiddleAmount"].rawNumber, RouterKind: routerKind, RouterAddress: routerAddress,
		},
		Dependencies: append([]string(nil), facts.dependencies...), QuoteVerification: "provider-signed-not-locally-verified", RawSignedQuoteJSON: raw,
	}, nil
}

// checkSignedQuote refuses a quote that does not say the same as the signed
// quote of the provider, which root is read from. It returns code unless the
// quote is expired.
func checkSignedQuote(root *bridgeJSONNode, quote MayanSwiftV2Quote, facts bridgeDirection, quoteValidity uint64, clock func() int64, code BridgeErrorCode) error {
	signed, err := validateProviderQuote(root, quote.RawSignedQuoteJSON, MayanSwiftV2QuoteRequest{
		SourceChainID: quote.SourceChainID, DestinationChainID: quote.DestinationChainID,
		SourceTokenDeploymentID: quote.SourceTokenDeploymentID, DestinationTokenDeploymentID: quote.DestinationTokenDeploymentID,
		AmountIn: quote.AmountIn, SlippageBps: quote.SlippageBps,
	}, facts, quoteValidity, clock)
	if bridgeCode(err) == BridgeQuoteExpired {
		return err
	}
	// The signed quote is read without the whitespace around it, but the
	// caller's exact bytes are what a plan is bound to.
	signed.RawSignedQuoteJSON = quote.RawSignedQuoteJSON
	if err != nil || !reflect.DeepEqual(signed, quote) {
		return bridgeError(code)
	}
	return nil
}
