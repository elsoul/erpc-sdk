package erpc

// The provider quote behind an order, checked against the normalized quote.

import (
	"errors"
	"math/big"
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

// localCheckRefundFees bounds the fees that a refund takes out of the order. Beside 10 USDC, they
// may take no larger share of it than the caller agreed to lose when the order is filled.
func localCheckRefundFees(quote MayanSwiftV2Quote, minimumIntermediate string, cancelFee, refundFee uint64) error {
	amountIn := localBigUint64(quote.AmountIn)
	agreed := new(big.Int).Sub(amountIn, localBigUint64(quote.MinimumAmountOut))
	if agreed.Sign() < 0 {
		agreed.SetInt64(0)
	}
	fees := new(big.Int).Add(new(big.Int).SetUint64(cancelFee), new(big.Int).SetUint64(refundFee))
	fees.Sub(fees, big.NewInt(localRefundFeeAllowance))
	if fees.Mul(fees, amountIn).Cmp(agreed.Mul(agreed, localBigUint64(minimumIntermediate))) > 0 {
		return localRefundFeesTooHigh
	}
	return nil
}

func localValidateRawQuote(root *bridgeJSONNode, quote MayanSwiftV2Quote, facts bridgeDirection) (localParsedQuote, error) {
	if root.start != 0 || len(quote.RawSignedQuoteJSON) > localMaxLocalResponseBytes {
		return localParsedQuote{}, errors.New("quote")
	}
	fromToken, err := bridgeProviderTokens(root, facts)
	if err != nil {
		return localParsedQuote{}, err
	}
	rawFromTokenContract, err := bridgeProviderString(fromToken, "contract", false)
	if err != nil {
		return localParsedQuote{}, err
	}
	typ, err := bridgeProviderString(root, "type", false)
	if err != nil || typ != "SWIFT" {
		return localParsedQuote{}, errors.New("quote")
	}
	version, err := bridgeProviderString(root, "swiftVersion", false)
	if err != nil || version != "V2" {
		return localParsedQuote{}, errors.New("quote")
	}
	gasless, err := bridgeProviderBool(root, "gasless")
	if err != nil || gasless {
		return localParsedQuote{}, errors.New("quote")
	}
	onlyBridging, err := bridgeProviderBool(root, "onlyBridging")
	if err != nil || onlyBridging {
		return localParsedQuote{}, errors.New("quote")
	}
	if wrap, present := bridgeObjectValue(root, "swiftWrapAndLock"); present && wrap != false {
		return localParsedQuote{}, errors.New("quote")
	}
	fromChain, err := bridgeProviderString(root, "fromChain", false)
	if err != nil || fromChain != facts.sourceName {
		return localParsedQuote{}, errors.New("quote")
	}
	toChain, err := bridgeProviderString(root, "toChain", false)
	if err != nil || toChain != facts.destinationName {
		return localParsedQuote{}, errors.New("quote")
	}
	slippageValue, err := bridgeProviderInteger(root, "slippageBps")
	if err != nil || slippageValue < 0 || uint64(slippageValue) != quote.SlippageBps {
		return localParsedQuote{}, errors.New("quote")
	}
	effective, err := bridgeProviderString(root, "effectiveAmountIn64", false)
	if err != nil || effective != quote.AmountIn {
		return localParsedQuote{}, errors.New("quote")
	}
	expected, err := bridgeProviderString(root, "expectedAmountOutBaseUnits", false)
	if err != nil || expected != quote.ExpectedAmountOut {
		return localParsedQuote{}, errors.New("quote")
	}
	minimum, err := bridgeProviderString(root, "minAmountOutBaseUnits", false)
	if err != nil || minimum != quote.MinimumAmountOut {
		return localParsedQuote{}, errors.New("quote")
	}
	received, err := bridgeProviderString(root, "minReceivedBaseUnits", false)
	if err != nil || received != quote.MinimumReceived {
		return localParsedQuote{}, errors.New("quote")
	}
	deadline, err := bridgeProviderString(root, "deadline64", false)
	if err != nil || deadline != quote.Deadline {
		return localParsedQuote{}, errors.New("quote")
	}
	quoteID, err := bridgeProviderString(root, "quoteId", false)
	if err != nil || !strings.EqualFold(quoteID, quote.QuoteID) {
		return localParsedQuote{}, errors.New("quote")
	}
	signature, err := bridgeProviderString(root, "signature", false)
	if err != nil || !strings.EqualFold(signature, quote.ProviderSignature) {
		return localParsedQuote{}, errors.New("quote")
	}
	leastOutput, err := localRawNumberLexeme(root, "minAmountOut")
	if err != nil {
		return localParsedQuote{}, err
	}
	if err := localDecimalUnits(leastOutput, quote.MinimumAmountOut); err != nil {
		return localParsedQuote{}, err
	}
	swiftInput, err := bridgeProviderAddress(root, "swiftInputContract", facts.sourceUSDCAddress)
	if err != nil || swiftInput != facts.sourceUSDCAddress {
		return localParsedQuote{}, errors.New("quote")
	}
	inputStandard, err := bridgeProviderString(root, "swiftInputContractStandard", false)
	if err != nil || inputStandard != providerWireStandard(facts.sourceChainID) {
		return localParsedQuote{}, errors.New("quote")
	}
	inputDecimals, err := bridgeProviderInteger(root, "swiftInputDecimals")
	if err != nil || inputDecimals != 6 {
		return localParsedQuote{}, errors.New("quote")
	}
	if _, err := bridgeProviderAddress(root, "swiftMayanContract", facts.swiftContract); err != nil {
		return localParsedQuote{}, errors.New("quote")
	}
	if value, present := bridgeObjectValue(root, "referrerBps"); !present || !bridgeIsZeroNumber(value) {
		return localParsedQuote{}, errors.New("quote")
	}
	if value, present := bridgeObjectValue(root, "protocolBps"); !present || !bridgeIsZeroNumber(value) {
		return localParsedQuote{}, errors.New("quote")
	}
	if value, present := bridgeObjectValue(root, "gasDrop"); !present || !bridgeIsZeroNumber(value) {
		return localParsedQuote{}, errors.New("quote")
	}
	modeValue, err := bridgeProviderInteger(root, "swiftAuctionMode")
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
	if value, present := bridgeObjectValue(root, "suggestedPriorityFee"); present {
		if err := localSafeRawInteger(value, 0, 100_000); err != nil {
			return localParsedQuote{}, errors.New("priority fee")
		}
	}
	if _, present := bridgeObjectValue(root, "memoHex"); present {
		return localParsedQuote{}, errors.New("forbidden")
	}
	for _, key := range []string{"customPayload", "referrer", "referrerAddress", "swiftRefundAddress", "permit", "approval", "approvalBatch", "separateSwapTx", "jito", "extraInstructions"} {
		if value, present := bridgeObjectValue(root, key); present && value != nil && value != false && value != "" {
			return localParsedQuote{}, errors.New("forbidden")
		}
	}
	middle, err := bridgeRequiredNode(root, "minMiddleAmount")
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
	rawRouter, rawRouterPresent := bridgeObjectValue(root, "evmSwapRouterAddress")
	if facts.asset != "usdc" && facts.sourceChainID == bridgeEthereumChainID {
		if !rawRouterPresent {
			return localParsedQuote{}, errors.New("router")
		}
		routerText, ok := rawRouter.(string)
		if !ok {
			return localParsedQuote{}, errors.New("router")
		}
		router, routerErr := normalizeEVMAddress(routerText, BridgeLocalPlanInvalid)
		if routerErr != nil || quote.SourceSwap.RouterKind == nil || *quote.SourceSwap.RouterKind != "provider-selected-evm" || quote.SourceSwap.RouterAddress == nil || router != *quote.SourceSwap.RouterAddress {
			return localParsedQuote{}, errors.New("router")
		}
		if rawCalldata, present := bridgeObjectValue(root, "evmSwapRouterCalldata"); present && rawCalldata != nil {
			calldataText, ok := rawCalldata.(string)
			if !ok {
				return localParsedQuote{}, errors.New("router calldata")
			}
			calldata, calldataErr := localCanonicalHexBytes(calldataText)
			if calldataErr != nil || len(calldata) > localMaxRouterCalldataBytes {
				return localParsedQuote{}, errors.New("router calldata")
			}
		}
	} else {
		if rawRouterPresent && rawRouter != nil {
			return localParsedQuote{}, errors.New("router")
		}
	}
	cancelFee, err := localRawUint64(root, "cancelRelayerFee64")
	if err != nil {
		return localParsedQuote{}, err
	}
	refundFee, err := localRawUint64(root, "refundRelayerFee64")
	if err != nil {
		return localParsedQuote{}, err
	}
	submitFee, err := localRawUint64(root, "submitRelayerFee64")
	if err != nil {
		return localParsedQuote{}, err
	}
	// The wallet submits its own order, and the Swift program on Solana then allows no fee for it.
	if facts.sourceChainID == bridgeSolanaChainID && submitFee != 0 {
		return localParsedQuote{}, errors.New("submit fee")
	}
	if err := localCheckRefundFees(quote, minimumIntermediate, cancelFee, refundFee); err != nil {
		return localParsedQuote{}, err
	}
	return localParsedQuote{raw: root, rawFromTokenContract: rawFromTokenContract, minimumIntermediateAmount: minimumIntermediate, mode: uint8(modeValue), cancelFee: cancelFee, refundFee: refundFee, submitFee: submitFee}, nil
}
