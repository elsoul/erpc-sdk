package erpc

// Reading and checking a quote as the provider returned it.

import (
	"encoding/json"
	"math"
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

func bridgeProviderUint64(node *bridgeJSONNode, key string, positive bool) (string, uint64, error) {
	value, err := bridgeProviderString(node, key, false)
	if err != nil {
		return "", 0, err
	}
	if positive {
		value, err = normalizePositiveUint64(value, BridgeProviderInvalidResponse)
		if err != nil {
			return "", 0, err
		}
		parsed, parseErr := strconv.ParseUint(value, 10, 64)
		if parseErr != nil {
			return "", 0, bridgeError(BridgeProviderInvalidResponse)
		}
		return value, parsed, nil
	}
	return normalizeCanonicalUint64(value, BridgeProviderInvalidResponse)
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

func bridgeQuoteDeadline(deadline uint64, margin uint64, clock func() int64) error {
	now := clock()
	if now < 0 {
		return bridgeError(BridgeQuoteExpired)
	}
	nowValue := uint64(now)
	if margin > ^uint64(0)-nowValue || deadline < nowValue+margin {
		return bridgeError(BridgeQuoteExpired)
	}
	return nil
}

type validatedBridgeProviderQuote struct {
	quote    MayanSwiftV2Quote
	deadline uint64
}

func validateProviderQuote(node *bridgeJSONNode, body string, request MayanSwiftV2QuoteRequest, facts bridgeDirection, config normalizedBridgeConfig, clock func() int64) (validatedBridgeProviderQuote, error) {
	if node == nil || node.objectEntries == nil {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	raw := body[node.start:node.end]
	if len(raw) > bridgeMaxRawQuoteBytes {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	typ, err := bridgeProviderString(node, "type", false)
	if err != nil || typ != "SWIFT" {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	version, err := bridgeProviderString(node, "swiftVersion", false)
	if err != nil || version != "V2" {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	gasless, err := bridgeProviderBool(node, "gasless")
	if err != nil || gasless {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	fromChain, err := bridgeProviderString(node, "fromChain", false)
	if err != nil || fromChain != facts.sourceName {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	toChain, err := bridgeProviderString(node, "toChain", false)
	if err != nil || toChain != facts.destinationName {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	slippage, err := bridgeProviderInteger(node, "slippageBps")
	if err != nil || slippage < 0 || slippage > 500 || uint64(slippage) != request.SlippageBps {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	onlyBridging, err := bridgeProviderBool(node, "onlyBridging")
	if err != nil || onlyBridging {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	effective, _, err := bridgeProviderUint64(node, "effectiveAmountIn64", true)
	if err != nil || effective != request.AmountIn {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	expected, expectedValue, err := bridgeProviderUint64(node, "expectedAmountOutBaseUnits", true)
	if err != nil {
		return validatedBridgeProviderQuote{}, err
	}
	minimum, minimumValue, err := bridgeProviderUint64(node, "minAmountOutBaseUnits", true)
	if err != nil {
		return validatedBridgeProviderQuote{}, err
	}
	received, receivedValue, err := bridgeProviderUint64(node, "minReceivedBaseUnits", true)
	if err != nil || minimumValue > expectedValue || receivedValue > minimumValue {
		if err != nil {
			return validatedBridgeProviderQuote{}, err
		}
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	deadlineText, deadlineValue, err := bridgeProviderUint64(node, "deadline64", true)
	if err != nil {
		return validatedBridgeProviderQuote{}, err
	}
	if err := bridgeQuoteDeadline(deadlineValue, config.quoteValidity, clock); err != nil {
		return validatedBridgeProviderQuote{}, err
	}
	fromToken, err := bridgeRequiredNode(node, "fromToken")
	if err != nil {
		return validatedBridgeProviderQuote{}, err
	}
	toToken, err := bridgeRequiredNode(node, "toToken")
	if err != nil {
		return validatedBridgeProviderQuote{}, err
	}
	if err := bridgeProviderToken(fromToken, facts.sourceTokenAddress, providerWireStandard(facts), facts.sourceProviderChainID, facts.sourceWormholeChainID, facts.sourceTokenMint, facts.sourceTokenName); err != nil {
		return validatedBridgeProviderQuote{}, err
	}
	destinationStandard := "erc20"
	if facts.destinationChainID == bridgeSolanaChainID {
		destinationStandard = "spl"
	}
	if err := bridgeProviderToken(toToken, facts.destinationTokenAddress, destinationStandard, facts.destinationProviderChainID, facts.destinationWormholeChainID, facts.destinationTokenMint, facts.destinationTokenName); err != nil {
		return validatedBridgeProviderQuote{}, err
	}
	if _, err := bridgeProviderAddress(node, "swiftInputContract", facts.sourceUSDCAddress); err != nil {
		return validatedBridgeProviderQuote{}, err
	}
	inputStandard, err := bridgeProviderString(node, "swiftInputContractStandard", false)
	if err != nil || inputStandard != providerWireStandard(facts) {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	inputDecimals, err := bridgeProviderInteger(node, "swiftInputDecimals")
	if err != nil || inputDecimals != 6 {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	if _, err := bridgeProviderAddress(node, "swiftMayanContract", facts.swiftContract); err != nil {
		return validatedBridgeProviderQuote{}, err
	}
	middle, err := bridgeRequiredNode(node, "minMiddleAmount")
	if err != nil {
		return validatedBridgeProviderQuote{}, err
	}
	middleNumber, ok := middle.value.(json.Number)
	if !ok || middle.rawNumber == "" {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	middleValue, parseErr := strconv.ParseFloat(middleNumber.String(), 64)
	if parseErr != nil || math.IsNaN(middleValue) || math.IsInf(middleValue, 0) || middleValue <= 0 {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	var routerAddress, routerKind *string
	if facts.asset == "usdc" {
		if value, present := bridgeObjectValue(node, "evmSwapRouterAddress"); present && value != nil {
			return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
		}
	} else if facts.sourceChainID == bridgeEthereumChainID {
		providerRouter, routerErr := bridgeProviderString(node, "evmSwapRouterAddress", false)
		if routerErr != nil {
			return validatedBridgeProviderQuote{}, routerErr
		}
		normalizedRouter, routerErr := normalizeEVMAddress(providerRouter, BridgeProviderInvalidResponse)
		if routerErr != nil {
			return validatedBridgeProviderQuote{}, routerErr
		}
		routerAddress = bridgeOptionalString(normalizedRouter)
		routerKind = bridgeOptionalString("provider-selected-evm")
	} else {
		routerAddress = bridgeOptionalString(bridgeSolanaJupiterV6)
		routerKind = bridgeOptionalString("jupiter-v6")
		if value, present := bridgeObjectValue(node, "evmSwapRouterAddress"); present && value != nil {
			return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
		}
	}
	quoteID, err := bridgeProviderString(node, "quoteId", false)
	if err != nil || !isHexSized(quoteID, 32) {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	signature, err := bridgeProviderString(node, "signature", false)
	if err != nil || !isHexSized(signature, 130) {
		return validatedBridgeProviderQuote{}, bridgeError(BridgeProviderInvalidResponse)
	}
	dependencies := append([]string(nil), facts.dependencies...)
	return validatedBridgeProviderQuote{
		quote: MayanSwiftV2Quote{
			QuoteKind: "mayan-swift-v2", ProviderID: "mayan-swift-v2",
			SourceChainID: request.SourceChainID, DestinationChainID: request.DestinationChainID,
			SourceTokenDeploymentID: request.SourceTokenDeploymentID, DestinationTokenDeploymentID: request.DestinationTokenDeploymentID,
			AmountIn: effective, ExpectedAmountOut: expected, MinimumAmountOut: minimum, MinimumReceived: received,
			Deadline: deadlineText, SlippageBps: uint64(slippage), QuoteID: strings.ToLower(quoteID), ProviderSignature: strings.ToLower(signature),
			SourceSwap: MayanSwiftV2SourceSwap{
				Required: facts.sourceSwapRequired,
				InputTokenDeploymentID: func() string {
					if facts.asset == "usdc" {
						return facts.sourceUSDCDeployment
					}
					return facts.sourceTokenDeployment
				}(),
				IntermediateTokenDeploymentID: facts.sourceUSDCDeployment, IntermediateTokenAddress: facts.sourceUSDCAddress,
				IntermediateTokenStandard: providerWireStandard(facts), IntermediateTokenDecimals: 6,
				ProviderMinimumAmount: middle.rawNumber, RouterKind: routerKind, RouterAddress: routerAddress,
			},
			Dependencies: dependencies, QuoteVerification: "provider-signed-not-locally-verified", RawSignedQuoteJSON: raw,
		},
		deadline: deadlineValue,
	}, nil
}
