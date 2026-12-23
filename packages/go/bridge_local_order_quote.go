package erpc

// The provider quote behind an order, checked against the normalized quote.

import (
	"errors"
	"strings"
)

type localParsedQuote struct {
	raw                       *bridgeJSONNode
	rawFromTokenContract      string
	minimumIntermediateAmount string
	mode                      uint8
	cancelFee                 uint64
	refundFee                 uint64
	submitFee                 uint64
}

func localProviderAddress(node *bridgeJSONNode, key, expected string) (string, error) {
	value, err := bridgeProviderString(node, key, false)
	if err != nil || !providerAddressEquals(value, expected) {
		return "", errors.New("address")
	}
	if isEVMAddress(value) {
		return strings.ToLower(value), nil
	}
	return value, nil
}

func localProviderToken(node *bridgeJSONNode, facts bridgeDirection, source bool) error {
	if node == nil || node.objectEntries == nil {
		return errors.New("token")
	}
	address, standard, chainID, wormholeID, mint, name := facts.destinationTokenAddress, localProviderStandard(facts.destinationChainID), facts.destinationProviderChainID, facts.destinationWormholeChainID, facts.destinationTokenMint, facts.destinationTokenName
	if source {
		address, standard, chainID, wormholeID, mint, name = facts.sourceTokenAddress, localProviderStandard(facts.sourceChainID), facts.sourceProviderChainID, facts.sourceWormholeChainID, facts.sourceTokenMint, facts.sourceTokenName
	}
	contract, err := localString(node, "contract", false)
	if err != nil || !providerAddressEquals(contract, address) {
		return errors.New("token")
	}
	providerMint, err := localString(node, "mint", true)
	if err != nil || providerMint != mint {
		return errors.New("token")
	}
	origin, err := localString(node, "realOriginContractAddress", false)
	if err != nil || !providerAddressEquals(origin, address) {
		return errors.New("token")
	}
	providerName, err := localString(node, "name", false)
	if err != nil || providerName != name {
		return errors.New("token")
	}
	providerStandardValue, err := localString(node, "standard", false)
	if err != nil || providerStandardValue != standard {
		return errors.New("token")
	}
	chain, err := localInteger(node, "chainId")
	if err != nil || chain != int64(chainID) {
		return errors.New("token")
	}
	wormhole, err := localInteger(node, "wChainId")
	if err != nil || wormhole != int64(wormholeID) {
		return errors.New("token")
	}
	originChain, err := localInteger(node, "realOriginChainId")
	if err != nil || originChain != int64(wormholeID) {
		return errors.New("token")
	}
	decimals, err := localInteger(node, "decimals")
	if err != nil || decimals != 6 {
		return errors.New("token")
	}
	return nil
}

func localValidateRawQuote(quote MayanSwiftV2Quote, facts bridgeDirection) (localParsedQuote, error) {
	root, err := parseBridgeJSON(quote.RawSignedQuoteJSON)
	if err != nil || root == nil || root.objectEntries == nil || root.start != 0 || len(quote.RawSignedQuoteJSON) > localMaxLocalResponseBytes {
		return localParsedQuote{}, errors.New("quote")
	}
	fromToken, err := localRequiredNode(root, "fromToken")
	if err != nil {
		return localParsedQuote{}, err
	}
	toToken, err := localRequiredNode(root, "toToken")
	if err != nil {
		return localParsedQuote{}, err
	}
	if err := localProviderToken(fromToken, facts, true); err != nil {
		return localParsedQuote{}, err
	}
	if err := localProviderToken(toToken, facts, false); err != nil {
		return localParsedQuote{}, err
	}
	typ, err := localString(root, "type", false)
	if err != nil || typ != "SWIFT" {
		return localParsedQuote{}, errors.New("quote")
	}
	version, err := localString(root, "swiftVersion", false)
	if err != nil || version != "V2" {
		return localParsedQuote{}, errors.New("quote")
	}
	gasless, err := localBool(root, "gasless")
	if err != nil || gasless {
		return localParsedQuote{}, errors.New("quote")
	}
	onlyBridging, err := localBool(root, "onlyBridging")
	if err != nil || onlyBridging {
		return localParsedQuote{}, errors.New("quote")
	}
	if wrap, present := localObjectValue(root, "swiftWrapAndLock"); present && wrap != false {
		return localParsedQuote{}, errors.New("quote")
	}
	fromChain, err := localString(root, "fromChain", false)
	if err != nil || fromChain != facts.sourceName {
		return localParsedQuote{}, errors.New("quote")
	}
	toChain, err := localString(root, "toChain", false)
	if err != nil || toChain != facts.destinationName {
		return localParsedQuote{}, errors.New("quote")
	}
	slippageValue, err := localInteger(root, "slippageBps")
	if err != nil || slippageValue < 0 || uint64(slippageValue) != quote.SlippageBps {
		return localParsedQuote{}, errors.New("quote")
	}
	validateRawDecimal := func(key, canonical string) error {
		lexeme, lexemeErr := localRawNumberLexeme(root, key, true)
		if lexemeErr != nil {
			return lexemeErr
		}
		return localDecimalUnits(lexeme, canonical)
	}
	if err := validateRawDecimal("effectiveAmountIn", quote.AmountIn); err != nil {
		return localParsedQuote{}, err
	}
	effective, err := localString(root, "effectiveAmountIn64", false)
	if err != nil || effective != quote.AmountIn {
		return localParsedQuote{}, errors.New("quote")
	}
	expected, err := localString(root, "expectedAmountOutBaseUnits", false)
	if err != nil || expected != quote.ExpectedAmountOut {
		return localParsedQuote{}, errors.New("quote")
	}
	minimum, err := localString(root, "minAmountOutBaseUnits", false)
	if err != nil || minimum != quote.MinimumAmountOut {
		return localParsedQuote{}, errors.New("quote")
	}
	received, err := localString(root, "minReceivedBaseUnits", false)
	if err != nil || received != quote.MinimumReceived {
		return localParsedQuote{}, errors.New("quote")
	}
	deadline, err := localString(root, "deadline64", false)
	if err != nil || deadline != quote.Deadline {
		return localParsedQuote{}, errors.New("quote")
	}
	quoteID, err := localString(root, "quoteId", false)
	if err != nil || !strings.EqualFold(quoteID, quote.QuoteID) {
		return localParsedQuote{}, errors.New("quote")
	}
	signature, err := localString(root, "signature", false)
	if err != nil || !strings.EqualFold(signature, quote.ProviderSignature) {
		return localParsedQuote{}, errors.New("quote")
	}
	if err := validateRawDecimal("expectedAmountOut", quote.ExpectedAmountOut); err != nil {
		return localParsedQuote{}, err
	}
	if err := validateRawDecimal("minAmountOut", quote.MinimumAmountOut); err != nil {
		return localParsedQuote{}, err
	}
	if err := validateRawDecimal("minReceived", quote.MinimumReceived); err != nil {
		return localParsedQuote{}, err
	}
	swiftInput, err := localProviderAddress(root, "swiftInputContract", facts.sourceUSDCAddress)
	if err != nil || swiftInput != facts.sourceUSDCAddress {
		return localParsedQuote{}, errors.New("quote")
	}
	inputStandard, err := localString(root, "swiftInputContractStandard", false)
	if err != nil || inputStandard != localProviderStandard(facts.sourceChainID) {
		return localParsedQuote{}, errors.New("quote")
	}
	inputDecimals, err := localInteger(root, "swiftInputDecimals")
	if err != nil || inputDecimals != 6 {
		return localParsedQuote{}, errors.New("quote")
	}
	if _, err := localProviderAddress(root, "swiftMayanContract", facts.swiftContract); err != nil {
		return localParsedQuote{}, errors.New("quote")
	}
	if value, present := localObjectValue(root, "referrerBps"); !present || !localRawNumberZero(value) {
		return localParsedQuote{}, errors.New("quote")
	}
	if value, present := localObjectValue(root, "protocolBps"); !present || !localRawNumberZero(value) {
		return localParsedQuote{}, errors.New("quote")
	}
	if value, present := localObjectValue(root, "gasDrop"); !present || !localRawNumberZero(value) {
		return localParsedQuote{}, errors.New("quote")
	}
	modeValue, err := localInteger(root, "swiftAuctionMode")
	if err != nil || (modeValue != 2 && modeValue != 3) || modeValue != int64(func() uint8 {
		if facts.asset == "usdc" {
			return 3
		}
		return 2
	}()) {
		return localParsedQuote{}, errors.New("mode")
	}
	if modeValue == 3 && (expected != minimum || minimum != received) {
		return localParsedQuote{}, errors.New("guaranteed output")
	}
	if value, present := localObjectValue(root, "suggestedPriorityFee"); present {
		if err := localSafeRawInteger(value, 0, 100_000); err != nil {
			return localParsedQuote{}, errors.New("priority fee")
		}
	}
	for _, key := range []string{"customPayload", "memoHex", "referrer", "referrerAddress", "swiftRefundAddress", "permit", "approval", "approvalBatch", "separateSwapTx", "jito", "extraInstructions"} {
		if value, present := localObjectValue(root, key); present && value != nil && value != false && value != "" {
			return localParsedQuote{}, errors.New("forbidden")
		}
	}
	middle, err := localRequiredNode(root, "minMiddleAmount")
	if err != nil || middle.rawNumber == "" {
		return localParsedQuote{}, errors.New("minimum")
	}
	minimumIntermediate, err := localExactIntermediateAmount(middle.rawNumber, facts.asset == "usdc", quote.AmountIn)
	if err != nil {
		return localParsedQuote{}, err
	}
	if quote.SourceSwap.ProviderMinimumAmount != middle.rawNumber {
		return localParsedQuote{}, errors.New("provider minimum")
	}
	rawRouter, rawRouterPresent := localObjectValue(root, "evmSwapRouterAddress")
	rawCalldata, rawCalldataPresent := localObjectValue(root, "evmSwapRouterCalldata")
	if facts.asset != "usdc" && facts.sourceChainID == bridgeEthereumChainID {
		if !rawRouterPresent {
			return localParsedQuote{}, errors.New("router")
		}
		routerText, ok := rawRouter.(string)
		if !ok {
			return localParsedQuote{}, errors.New("router")
		}
		router, routerErr := localNormalizeEVMAddress(routerText)
		if routerErr != nil || quote.SourceSwap.RouterKind == nil || *quote.SourceSwap.RouterKind != "provider-selected-evm" || quote.SourceSwap.RouterAddress == nil || router != *quote.SourceSwap.RouterAddress {
			return localParsedQuote{}, errors.New("router")
		}
		if rawCalldataPresent && rawCalldata != nil {
			calldataText, ok := rawCalldata.(string)
			if !ok {
				return localParsedQuote{}, errors.New("router calldata")
			}
			calldata, calldataErr := localCanonicalHexBytes(calldataText, false)
			if calldataErr != nil || len(calldata) > localMaxRouterCalldataBytes {
				return localParsedQuote{}, errors.New("router calldata")
			}
		}
	} else {
		if rawRouterPresent && rawRouter != nil {
			return localParsedQuote{}, errors.New("router")
		}
		if rawCalldataPresent && rawCalldata != nil {
			return localParsedQuote{}, errors.New("router calldata")
		}
	}
	cancelFee, err := localRawUint64(root, "cancelRelayerFee64", true)
	if err != nil {
		return localParsedQuote{}, err
	}
	refundFee, err := localRawUint64(root, "refundRelayerFee64", true)
	if err != nil {
		return localParsedQuote{}, err
	}
	submitFee, err := localRawUint64(root, "submitRelayerFee64", true)
	if err != nil {
		return localParsedQuote{}, err
	}
	return localParsedQuote{raw: root, rawFromTokenContract: func() string {
		value, _ := localString(fromToken, "contract", false)
		return value
	}(), minimumIntermediateAmount: minimumIntermediate, mode: uint8(modeValue), cancelFee: cancelFee, refundFee: refundFee, submitFee: submitFee}, nil
}
