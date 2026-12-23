package erpc

// Unsigned transactions built by the provider, and the checks on them.

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
)

func buildRequestBody(quote MayanSwiftV2Quote, sourceChain string, swapper, destination string, refund *string) string {
	params := fmt.Sprintf("{\"swapperAddress\":%s,\"destinationAddress\":%s", strconv.Quote(swapper), strconv.Quote(destination))
	if sourceChain == bridgeEthereumChainID {
		params += ",\"signerChainId\":1"
	}
	if refund != nil {
		params += ",\"swiftRefundAddress\":" + strconv.Quote(*refund)
	}
	params += "}"
	return "{\"quote\":" + quote.RawSignedQuoteJSON + ",\"params\":" + params + "}"
}

func isNumericZero(value any) bool {
	switch typed := value.(type) {
	case json.Number:
		parsed, err := strconv.ParseFloat(typed.String(), 64)
		return err == nil && math.IsInf(parsed, 0) == false && math.IsNaN(parsed) == false && parsed == 0
	case string:
		if typed == "0" {
			return true
		}
		if len(typed) > 2 && typed[0] == '0' && (typed[1] == 'x' || typed[1] == 'X') {
			for _, value := range typed[2:] {
				if value != '0' {
					return false
				}
			}
			return true
		}
	}
	return false
}

func normalizeBridgeChainAddress(value, chain string, code BridgeErrorCode) (string, error) {
	if chain == bridgeEthereumChainID {
		return normalizeEVMAddress(value, code)
	}
	if _, ok := bridgeBase58Decode(value, 32); !ok {
		return "", bridgeError(code)
	}
	return value, nil
}

func isCanonicalSolanaAddress(value string) bool {
	_, ok := bridgeBase58Decode(value, 32)
	return ok
}

func rejectAddressFromOtherChain(value, expectedChain string) error {
	evm := isEVMAddress(value) && !bridgeIsZeroEVMAddress(value)
	solana := isCanonicalSolanaAddress(value)
	if expectedChain == bridgeEthereumChainID && solana || expectedChain == bridgeSolanaChainID && evm {
		return bridgeError(BridgeQuoteMismatch)
	}
	return nil
}

func validateRawQuoteForBuild(quote MayanSwiftV2Quote, request MayanSwiftV2QuoteRequest, facts bridgeDirection, config normalizedBridgeConfig, clock func() int64) (MayanSwiftV2Quote, error) {
	root, err := parseBridgeJSON(quote.RawSignedQuoteJSON)
	if err != nil || root.objectEntries == nil || root.start != 0 || root.end != len(quote.RawSignedQuoteJSON) {
		return MayanSwiftV2Quote{}, bridgeError(BridgeQuoteMismatch)
	}
	validated, err := validateProviderQuote(root, quote.RawSignedQuoteJSON, request, facts, config, clock)
	if err != nil {
		if bridgeCode(err) == BridgeQuoteExpired {
			return MayanSwiftV2Quote{}, err
		}
		return MayanSwiftV2Quote{}, bridgeError(BridgeQuoteMismatch)
	}
	if !bridgeQuoteEqual(validated.quote, quote) {
		return MayanSwiftV2Quote{}, bridgeError(BridgeQuoteMismatch)
	}
	return cloneBridgeQuote(quote), nil
}

func validateEVMBuildResult(wrapper *bridgeJSONNode, swapper string, facts bridgeDirection) (MayanSwiftV2UnsignedTransaction, error) {
	category, err := bridgeProviderString(wrapper, "chainCategory", false)
	if err != nil || category != "evm" {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	quoteType, err := bridgeProviderString(wrapper, "quoteType", false)
	if err != nil || quoteType != "SWIFT" {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	gasless, err := bridgeProviderBool(wrapper, "gasless")
	if err != nil || gasless {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	transaction, err := bridgeRequiredNode(wrapper, "transaction")
	if err != nil || transaction.objectEntries == nil {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	to, err := bridgeProviderString(transaction, "to", false)
	if err != nil || !providerAddressEquals(to, bridgeEthereumForwarder) {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	chainID, err := bridgeProviderInteger(transaction, "chainId")
	if err != nil || chainID != 1 {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	value, present := bridgeObjectValue(transaction, "value")
	if !present || !isNumericZero(value) {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	data, err := bridgeProviderString(transaction, "data", false)
	if err != nil {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	data = strings.ToLower(data)
	selector := facts.forwarderFunctionSelector
	if selector == "" {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	minimumWords := 13
	if facts.asset == "usdc" {
		minimumWords = 10
	}
	if len(data) < 2+8+minimumWords*64 || len(data)%2 != 0 || len(data) < 2 || data[0:2] != "0x" || !strings.HasPrefix(data, selector) {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	for i := 2; i < len(data); i++ {
		if !bridgeIsHexDigit(data[i]) {
			return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
		}
	}
	return MayanSwiftV2UnsignedTransaction{Kind: "evm-unsigned-transaction", ChainID: bridgeEthereumChainID, From: swapper, To: bridgeEthereumForwarder, Data: data, Value: "0"}, nil
}

func validateSolanaBuildResult(wrapper *bridgeJSONNode, swapper string) (MayanSwiftV2UnsignedTransaction, error) {
	category, err := bridgeProviderString(wrapper, "chainCategory", false)
	if err != nil || category != "svm" {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	quoteType, err := bridgeProviderString(wrapper, "quoteType", false)
	if err != nil || quoteType != "SWIFT" {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	if gasless, present := bridgeObjectValue(wrapper, "gasless"); present && gasless != false {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	transactionNode, err := bridgeRequiredNode(wrapper, "transaction")
	if err != nil {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	transaction, ok := transactionNode.value.(string)
	if !ok || validateSolanaWireTransaction(transaction, swapper) != nil {
		return MayanSwiftV2UnsignedTransaction{}, bridgeError(BridgeBuildInvalid)
	}
	return MayanSwiftV2UnsignedTransaction{Kind: "solana-v0-unsigned-transaction", ChainID: bridgeSolanaChainID, FeePayer: swapper, TransactionBase64: transaction}, nil
}

func validateBuildResponse(response bridgeProviderResponse, quote MayanSwiftV2Quote, facts bridgeDirection, swapper string) (MayanSwiftV2Build, error) {
	if response.root.objectEntries == nil {
		return MayanSwiftV2Build{}, bridgeError(BridgeBuildInvalid)
	}
	success, ok := bridgeObjectValue(response.root, "success")
	if !ok || success != true {
		return MayanSwiftV2Build{}, bridgeError(BridgeBuildInvalid)
	}
	wrapper, err := bridgeRequiredNode(response.root, "transaction")
	if err != nil || wrapper.objectEntries == nil {
		return MayanSwiftV2Build{}, bridgeError(BridgeBuildInvalid)
	}
	if signers, present := bridgeObjectValue(wrapper, "signers"); present && signers != nil {
		node, _ := bridgeObjectNode(wrapper, "signers")
		if node == nil || node.arrayItems == nil || len(node.arrayItems) != 0 {
			return MayanSwiftV2Build{}, bridgeError(BridgeBuildInvalid)
		}
	}
	if swapMessage, present := bridgeObjectValue(wrapper, "swapMessageV0Params"); present && swapMessage != nil {
		return MayanSwiftV2Build{}, bridgeError(BridgeBuildInvalid)
	}
	var transaction MayanSwiftV2UnsignedTransaction
	if facts.sourceChainID == bridgeEthereumChainID {
		transaction, err = validateEVMBuildResult(wrapper, swapper, facts)
	} else {
		transaction, err = validateSolanaBuildResult(wrapper, swapper)
	}
	if err != nil {
		return MayanSwiftV2Build{}, bridgeError(BridgeBuildInvalid)
	}
	var allowance *MayanSwiftV2Allowance
	if facts.sourceChainID == bridgeEthereumChainID {
		allowance = &MayanSwiftV2Allowance{TokenDeploymentID: facts.sourceTokenDeployment, TokenAddress: facts.sourceTokenAddress, Owner: swapper, Spender: bridgeEthereumForwarder, RequiredAmount: quote.AmountIn}
	}
	return MayanSwiftV2Build{
		BuildKind: "mayan-swift-v2-unsigned", ProviderID: "mayan-swift-v2", Quote: cloneBridgeQuote(quote),
		SourceChainID: quote.SourceChainID, DestinationChainID: quote.DestinationChainID, Transaction: transaction,
		Allowance:            allowance,
		Validation:           MayanSwiftV2BuildValidation{Level: "structural", QuoteSignatureLocallyVerified: false, TransactionSemanticsLocallyVerified: false, SettlementLocallyVerified: false},
		RawProviderBuildJSON: response.text,
	}, nil
}

func (c *MayanSwiftV2BridgeClient) BuildUnsigned(ctx context.Context, request MayanSwiftV2BuildRequest) (MayanSwiftV2Build, error) {
	quote := cloneBridgeQuote(request.Quote)
	normalizedQuote, facts, err := validateNormalizedBridgeQuote(quote, BridgeQuoteMismatch)
	if err != nil {
		return MayanSwiftV2Build{}, err
	}
	requestForQuote := MayanSwiftV2QuoteRequest{SourceChainID: normalizedQuote.SourceChainID, DestinationChainID: normalizedQuote.DestinationChainID, SourceTokenDeploymentID: normalizedQuote.SourceTokenDeploymentID, DestinationTokenDeploymentID: normalizedQuote.DestinationTokenDeploymentID, AmountIn: normalizedQuote.AmountIn, SlippageBps: normalizedQuote.SlippageBps}
	if err := validateBridgeCapability(facts); err != nil {
		return MayanSwiftV2Build{}, bridgeError(BridgeQuoteMismatch)
	}
	if err := rejectAddressFromOtherChain(request.SwapperAddress, facts.sourceChainID); err != nil {
		return MayanSwiftV2Build{}, err
	}
	swapper, err := normalizeBridgeChainAddress(request.SwapperAddress, facts.sourceChainID, BridgeInvalidArgument)
	if err != nil {
		return MayanSwiftV2Build{}, err
	}
	destination, err := normalizeBridgeChainAddress(request.DestinationAddress, facts.destinationChainID, BridgeInvalidArgument)
	if err != nil {
		return MayanSwiftV2Build{}, err
	}
	var refund *string
	if request.RefundAddress != nil {
		normalizedRefund, refundErr := normalizeBridgeChainAddress(*request.RefundAddress, facts.sourceChainID, BridgeInvalidArgument)
		if refundErr != nil {
			return MayanSwiftV2Build{}, refundErr
		}
		refund = &normalizedRefund
	}
	if c.config.get().builderAPIKey == "" && !c.config.get().allowBuild {
		return MayanSwiftV2Build{}, bridgeError(BridgeProviderAuthRequired)
	}
	validatedQuote, err := validateRawQuoteForBuild(normalizedQuote, requestForQuote, facts, c.config.get(), c.clock)
	if err != nil {
		return MayanSwiftV2Build{}, err
	}
	body := buildRequestBody(validatedQuote, facts.sourceChainID, swapper, destination, refund)
	response, err := c.providerJSON(ctx, bridgeEndpointPath(c.config.get().builderEndpoint, "/build"), http.MethodPost, body, true, bridgeBuildOperation)
	if err != nil {
		return MayanSwiftV2Build{}, err
	}
	deadline, parseErr := strconv.ParseUint(validatedQuote.Deadline, 10, 64)
	if parseErr != nil {
		return MayanSwiftV2Build{}, bridgeError(BridgeQuoteExpired)
	}
	if err := bridgeQuoteDeadline(deadline, c.config.get().quoteValidity, c.clock); err != nil {
		return MayanSwiftV2Build{}, err
	}
	return validateBuildResponse(response, validatedQuote, facts, swapper)
}
