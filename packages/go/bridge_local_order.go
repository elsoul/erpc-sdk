package erpc

// Order bytes and order hash, and the hashes that bind a plan to its quote.

import (
	"errors"
	"strconv"
)

func localQuoteBindingHash(facts bridgeDirection, quote MayanSwiftV2Quote, rawQuoteSHA256, orderNonce, swapperAddress, destinationAddress string) (string, error) {
	return localStableHash(map[string]any{
		"capabilityId":                 facts.capabilityID,
		"destinationAddress":           destinationAddress,
		"destinationChainId":           facts.destinationChainID,
		"destinationTokenDeploymentId": facts.destinationTokenDeployment,
		"orderNonce":                   orderNonce,
		"quoteId":                      quote.QuoteID,
		"rawQuoteSha256":               rawQuoteSHA256,
		"sourceChainId":                facts.sourceChainID,
		"sourceTokenDeploymentId":      facts.sourceTokenDeployment,
		"swapperAddress":               swapperAddress,
	})
}

func localSourceSwapPlanProjection(plan MayanSwiftV2LocalSourceSwapPlan) map[string]any {
	if plan.Kind == "none" {
		return map[string]any{"kind": "none"}
	}
	if plan.Kind == "evm-router" {
		return map[string]any{
			"kind":              plan.Kind,
			"routerAddress":     plan.RouterAddress,
			"calldata":          plan.Calldata,
			"rawResponseSha256": plan.RawResponseSHA256,
		}
	}
	instructions := make([]any, len(plan.Instructions))
	for index, instruction := range plan.Instructions {
		accounts := make([]any, len(instruction.Accounts))
		for accountIndex, account := range instruction.Accounts {
			accounts[accountIndex] = map[string]any{
				"pubkey":     account.Pubkey,
				"isSigner":   account.IsSigner,
				"isWritable": account.IsWritable,
			}
		}
		instructions[index] = map[string]any{
			"programId":  instruction.ProgramID,
			"accounts":   accounts,
			"dataBase64": instruction.DataBase64,
		}
	}
	return map[string]any{
		"kind":                        plan.Kind,
		"instructions":                instructions,
		"addressLookupTableAddresses": append([]string{}, plan.AddressLookupTableAddresses...),
		"rawResponseSha256":           plan.RawResponseSHA256,
	}
}

func localPlanHash(binding string, sourceSwap MayanSwiftV2LocalSourceSwapPlan) (string, error) {
	return localStableHash(map[string]any{
		"quoteBindingHash": binding,
		"sourceSwap":       localSourceSwapPlanProjection(sourceSwap),
	})
}

func localSwiftRandom(quoteID, orderNonce string) ([]byte, error) {
	quoteBytes, err := localHexToBytes(quoteID)
	if err != nil || len(quoteBytes) != 16 {
		return nil, errors.New("random")
	}
	nonceBytes, err := localHexToBytes(orderNonce)
	if err != nil || len(nonceBytes) != 16 {
		return nil, errors.New("random")
	}
	return localConcat(quoteBytes, nonceBytes), nil
}

func localOrderPreimage(quote MayanSwiftV2Quote, facts bridgeDirection, swapperAddress, destinationAddress, orderNonce string, cancelFee, refundFee uint64, mode uint8) ([]byte, error) {
	destinationMinimum, err := strconv.ParseUint(quote.MinimumAmountOut, 10, 64)
	if err != nil || destinationMinimum == 0 {
		return nil, errors.New("order")
	}
	swapper, err := localNativeAddressBytes(swapperAddress, facts.sourceChainID)
	if err != nil {
		return nil, err
	}
	sourceToken, err := localNativeAddressBytes(facts.sourceUSDCAddress, facts.sourceChainID)
	if err != nil {
		return nil, err
	}
	destination, err := localNativeAddressBytes(destinationAddress, facts.destinationChainID)
	if err != nil {
		return nil, err
	}
	destinationToken, err := localNativeAddressBytes(facts.destinationTokenAddress, facts.destinationChainID)
	if err != nil {
		return nil, err
	}
	deadline, err := strconv.ParseUint(quote.Deadline, 10, 64)
	if err != nil || deadline == 0 {
		return nil, errors.New("order")
	}
	random, err := localSwiftRandom(quote.QuoteID, orderNonce)
	if err != nil {
		return nil, err
	}
	parts := [][]byte{
		{1}, swapper, localWriteUint16BE(uint16(facts.sourceWormholeChainID)), sourceToken,
		destination, localWriteUint16BE(uint16(facts.destinationWormholeChainID)), destinationToken,
		localWriteUint64BE(destinationMinimum), localWriteUint64BE(0), localWriteUint64BE(cancelFee),
		localWriteUint64BE(refundFee), localWriteUint64BE(deadline), make([]byte, 32), {0, 0, mode}, random,
		make([]byte, 32),
	}
	result := localConcat(parts...)
	if len(result) != 272 {
		return nil, errors.New("order")
	}
	return result, nil
}

func localOrderHash(quote MayanSwiftV2Quote, facts bridgeDirection, swapperAddress, destinationAddress, orderNonce string, cancelFee, refundFee uint64, mode uint8) (string, error) {
	preimage, err := localOrderPreimage(quote, facts, swapperAddress, destinationAddress, orderNonce, cancelFee, refundFee, mode)
	if err != nil {
		return "", err
	}
	return "0x" + localKeccakHex(preimage), nil
}

// localOrder holds the canonical addresses and nonce of an order, and the
// hashes that bind a plan to it.
type localOrder struct {
	context          MayanSwiftV2LocalContext
	rawQuoteSHA256   string
	orderHash        string
	quoteBindingHash string
}

// localReadOrder checks an order whose quote is already checked. It returns
// code, unless the quote has expired since. An order locks the tokens until its
// deadline when nobody fills it, so a deadline can also be too far.
func localReadOrder(context MayanSwiftV2LocalContext, facts bridgeDirection, parsed localParsedQuote, quoteValidity uint64, clock func() int64, code BridgeErrorCode) (localOrder, error) {
	context, err := localNormalizeContextAddresses(context, facts)
	if err != nil {
		return localOrder{}, bridgeError(code)
	}
	if err := localValidateDestinationMinimumCompatibility(context.Quote.MinimumAmountOut); err != nil {
		return localOrder{}, bridgeError(code)
	}
	if err := bridgeQuoteDeadline(context.Quote.Deadline, quoteValidity, clock); err != nil {
		return localOrder{}, err
	}
	if mustLocalUint64(context.Quote.Deadline) > uint64(clock())+localMaxOrderSeconds {
		return localOrder{}, localStepError(localDeadlineTooFar, code)
	}
	rawQuoteSHA256 := localSHA256Hex([]byte(context.Quote.RawSignedQuoteJSON))
	orderHash, err := localOrderHash(context.Quote, facts, context.SwapperAddress, context.DestinationAddress, context.OrderNonce, parsed.cancelFee, parsed.refundFee, parsed.mode)
	if err != nil {
		return localOrder{}, bridgeError(code)
	}
	binding, err := localQuoteBindingHash(facts, context.Quote, rawQuoteSHA256, context.OrderNonce, context.SwapperAddress, context.DestinationAddress)
	if err != nil {
		return localOrder{}, bridgeError(code)
	}
	return localOrder{context: context, rawQuoteSHA256: rawQuoteSHA256, orderHash: orderHash, quoteBindingHash: binding}, nil
}
