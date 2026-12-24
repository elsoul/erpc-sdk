package erpc

// Unsigned transactions built by the provider, and the checks on them.

import (
	"context"
	"fmt"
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

// isNumericZero reports whether a provider sent zero, as a number, as "0", or
// in hexadecimal.
func isNumericZero(value any) bool {
	if text, ok := value.(string); ok && len(text) > 2 && text[0] == '0' && (text[1] == 'x' || text[1] == 'X') {
		return strings.Trim(text[2:], "0") == ""
	}
	return bridgeIsZeroNumber(value)
}

func normalizeBridgeChainAddress(value, chain string, code BridgeErrorCode) (string, error) {
	if chain == bridgeEthereumChainID {
		return normalizeEVMAddress(value, code)
	}
	if !isCanonicalSolanaAddress(value) {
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

func validateRawQuoteForBuild(quote MayanSwiftV2Quote, facts bridgeDirection, quoteValidity uint64, clock func() int64) error {
	root, err := parseBridgeJSON(quote.RawSignedQuoteJSON)
	if err != nil || root.start != 0 || root.end != len(quote.RawSignedQuoteJSON) {
		return bridgeError(BridgeQuoteMismatch)
	}
	return checkSignedQuote(root, quote, facts, quoteValidity, clock, BridgeQuoteMismatch)
}

// bridgeAllowance is what the owner has to approve before an Ethereum
// transaction can take the source token. Solana needs none.
func bridgeAllowance(facts bridgeDirection, owner, amount string) *MayanSwiftV2Allowance {
	if facts.sourceChainID != bridgeEthereumChainID {
		return nil
	}
	return &MayanSwiftV2Allowance{TokenDeploymentID: facts.sourceTokenDeployment, TokenAddress: facts.sourceTokenAddress, Owner: owner, Spender: bridgeEthereumForwarder, RequiredAmount: amount}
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
		if !isHexDigit(data[i]) {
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
	return MayanSwiftV2Build{
		BuildKind: "mayan-swift-v2-unsigned", ProviderID: "mayan-swift-v2", Quote: cloneBridgeQuote(quote),
		SourceChainID: quote.SourceChainID, DestinationChainID: quote.DestinationChainID, Transaction: transaction,
		Allowance:            bridgeAllowance(facts, swapper, quote.AmountIn),
		Validation:           MayanSwiftV2BuildValidation{Level: "structural", QuoteSignatureLocallyVerified: false, TransactionSemanticsLocallyVerified: false, SettlementLocallyVerified: false},
		RawProviderBuildJSON: response.text,
	}, nil
}

// BuildUnsigned asks the provider for the unsigned transaction of a quote, and checks its
// structure. The caller signs and sends it.
func (c *MayanSwiftV2BridgeClient) BuildUnsigned(ctx context.Context, request MayanSwiftV2BuildRequest) (MayanSwiftV2Build, error) {
	quote := cloneBridgeQuote(request.Quote)
	quote, facts, err := validateNormalizedBridgeQuote(quote, BridgeQuoteMismatch)
	if err != nil {
		return MayanSwiftV2Build{}, err
	}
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
	if !c.isReady() {
		return MayanSwiftV2Build{}, bridgeError(BridgeInvalidArgument)
	}
	if c.config.get().builderAPIKey == "" && !c.config.get().allowBuild {
		return MayanSwiftV2Build{}, bridgeError(BridgeProviderAuthRequired)
	}
	if err := validateRawQuoteForBuild(quote, facts, c.config.get().quoteValidity, c.clock); err != nil {
		return MayanSwiftV2Build{}, err
	}
	body := buildRequestBody(quote, facts.sourceChainID, swapper, destination, refund)
	response, err := c.providerJSON(ctx, endpointPath(c.config.get().builderEndpoint, "/build"), http.MethodPost, body, true, bridgeBuildOperation)
	if err != nil {
		return MayanSwiftV2Build{}, err
	}
	if err := bridgeQuoteDeadline(quote.Deadline, c.config.get().quoteValidity, c.clock); err != nil {
		return MayanSwiftV2Build{}, err
	}
	return validateBuildResponse(response, quote, facts, swapper)
}
