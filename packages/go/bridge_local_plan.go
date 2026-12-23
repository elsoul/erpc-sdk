package erpc

// Preparing a source-swap plan, and checking the plan a caller hands back.

import (
	"context"
	"errors"
	"math"
	"net/url"
	"reflect"
	"strconv"
	"strings"
	"time"
)

func localValidateSourceSwapEnvelope(quote MayanSwiftV2Quote, facts bridgeDirection, root *bridgeJSONNode, stateAddress, stateTokenAccount, swapper, minimumIntermediate string) (MayanSwiftV2LocalSourceSwapPlan, error) {
	if facts.asset == "usdc" {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("direct source swap")
	}
	if facts.sourceChainID == bridgeEthereumChainID {
		if !localExactObjectKeys(root, "swapRouterAddress", "swapRouterCalldata") {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
		routerValue, err := localString(root, "swapRouterAddress", false)
		if err != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, err
		}
		router, err := localNormalizeEVMAddress(routerValue)
		if err != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, err
		}
		if quote.SourceSwap.RouterAddress == nil || *quote.SourceSwap.RouterAddress != router || quote.SourceSwap.RouterKind == nil || *quote.SourceSwap.RouterKind != "provider-selected-evm" {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
		calldataValue, err := localString(root, "swapRouterCalldata", false)
		if err != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, err
		}
		calldata, err := localCanonicalHexBytes(calldataValue, false)
		if err != nil || len(calldata) > localMaxRouterCalldataBytes || !strings.HasPrefix(strings.ToLower(calldataValue), localEVMSourceSwapSelector) {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
		return MayanSwiftV2LocalSourceSwapPlan{Kind: "evm-router", RouterAddress: router, Calldata: "0x" + localBytesToHex(calldata), RawResponseSHA256: "", RawProviderSourceSwapJSON: ""}, nil
	}
	if value, present := localObjectValue(root, "tokenLedgerInstruction"); present && value != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	computeNode, err := localRequiredNode(root, "computeBudgetInstructions")
	if err != nil || computeNode.arrayItems == nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	setupNode, err := localRequiredNode(root, "setupInstructions")
	if err != nil || setupNode.arrayItems == nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	swapNode, err := localRequiredNode(root, "swapInstruction")
	if err != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	if value, present := localObjectValue(root, "cleanupInstruction"); present && value != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	otherNode, err := localRequiredNode(root, "otherInstructions")
	if err != nil || otherNode.arrayItems == nil || len(otherNode.arrayItems) != 0 {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	if value, present := localObjectValue(root, "simulationError"); present && value != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	if value, present := localObjectValue(root, "separateSwapTx"); present && value != false {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	if value, present := localObjectValue(root, "jito"); present && value != false && value != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	compute := make([]MayanSwiftV2LocalSourceSwapInstruction, len(computeNode.arrayItems))
	for index, node := range computeNode.arrayItems {
		compute[index], err = localInstructionFromNode(node)
		if err != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, err
		}
	}
	setup := make([]MayanSwiftV2LocalSourceSwapInstruction, len(setupNode.arrayItems))
	for index, node := range setupNode.arrayItems {
		setup[index], err = localInstructionFromNode(node)
		if err != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, err
		}
	}
	swap, err := localInstructionFromNode(swapNode)
	if err != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, err
	}
	if err := localValidateComputeInstructions(compute); err != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, err
	}
	if err := localValidateATASetup(setup, swapper, stateAddress, facts.sourceUSDCAddress); err != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, err
	}
	if err := localValidateJupiterInstruction(swap, facts, quote, stateTokenAccount, swapper, minimumIntermediate, root); err != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, err
	}
	altNode, err := localRequiredNode(root, "addressLookupTableAddresses")
	if err != nil || altNode.arrayItems == nil || len(altNode.arrayItems) > localMaxLookupTables {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	alts := make([]string, len(altNode.arrayItems))
	for index, item := range altNode.arrayItems {
		value, itemErr := item.value.(string)
		if !itemErr {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
		canonical, _, addressErr := localCanonicalSolanaAddress(value)
		if addressErr != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, addressErr
		}
		alts[index] = canonical
	}
	if value, present := localObjectValue(root, "prioritizationFeeLamports"); present {
		if err := localSafeRawInteger(value, 0, math.MaxInt64); err != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
	}
	if value, present := localObjectValue(root, "computeUnitLimit"); present {
		if err := localSafeRawInteger(value, 0, 1_400_000); err != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
	}
	instructions := make([]MayanSwiftV2LocalSourceSwapInstruction, 0, len(compute)+len(setup)+1)
	instructions = append(instructions, compute...)
	instructions = append(instructions, setup...)
	instructions = append(instructions, swap)
	return MayanSwiftV2LocalSourceSwapPlan{Kind: "solana-jupiter-v6", Instructions: instructions, AddressLookupTableAddresses: alts, RawResponseSHA256: "", RawProviderSourceSwapJSON: ""}, nil
}

func localQuoteDeadlineValid(clock func() int64, deadline uint64, margin uint64) error {
	if clock == nil {
		clock = func() int64 { return time.Now().Unix() }
	}
	now := clock()
	if now < 0 || margin > ^uint64(0)-uint64(now) || deadline < uint64(now)+margin {
		return bridgeError(BridgeQuoteExpired)
	}
	return nil
}

func localPrepareSourceSwap(ctx context.Context, runtime *mayanSwiftV2LocalRuntime, contextValue MayanSwiftV2LocalContext) (MayanSwiftV2SourceSwapPlan, error) {
	if runtime == nil || runtime.client == nil {
		return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
	}
	quote, facts, parsed, err := localValidateRouteQuote(contextValue.Quote, runtime.client.config.get().quoteValidity, runtime.clock)
	if err != nil {
		return MayanSwiftV2SourceSwapPlan{}, err
	}
	normalizedContext, err := localNormalizeContextAddresses(contextValue, facts)
	if err != nil {
		return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
	}
	deadline, err := strconv.ParseUint(quote.Deadline, 10, 64)
	if err != nil {
		return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
	}
	if err := localValidateDestinationMinimumCompatibility(quote.MinimumAmountOut); err != nil {
		return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
	}
	if err := localQuoteDeadlineValid(runtime.clock, deadline, runtime.client.config.get().quoteValidity); err != nil {
		return MayanSwiftV2SourceSwapPlan{}, err
	}
	rawQuoteSHA256 := localSHA256Hex([]byte(quote.RawSignedQuoteJSON))
	orderHash, err := localOrderHash(quote, facts, normalizedContext.SwapperAddress, normalizedContext.DestinationAddress, normalizedContext.OrderNonce, parsed.cancelFee, parsed.refundFee, parsed.mode)
	if err != nil {
		return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
	}
	binding, err := localQuoteBindingHash(facts, quote, rawQuoteSHA256, normalizedContext.OrderNonce, normalizedContext.SwapperAddress, normalizedContext.DestinationAddress)
	if err != nil {
		return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
	}
	sourceSwap := MayanSwiftV2LocalSourceSwapPlan{Kind: "none"}
	if facts.asset != "usdc" {
		sourceSwapEndpoint := ""
		if runtime.client.config.get().localBuild != nil {
			sourceSwapEndpoint = runtime.client.config.get().localBuild.SourceSwapEndpoint
		}
		endpoint, err := localEndpointURL(sourceSwapEndpoint)
		if err != nil {
			return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
		}
		var sourceURL *url.URL
		if facts.sourceChainID == bridgeEthereumChainID {
			sourceURL = localSourceSwapURL(endpoint, "evm", [][2]string{
				{"forwarderAddress", localEthereumForwarderProvider},
				{"slippageBps", strconv.FormatUint(quote.SlippageBps, 10)},
				{"fromToken", parsed.rawFromTokenContract},
				{"middleToken", facts.sourceUSDCAddress},
				{"chainName", facts.sourceName},
				{"amountIn64", quote.AmountIn},
				{"sdkVersion", localMayanOracleSDKVersion},
			})
		} else {
			minimumLexeme := ""
			middleNode, middleErr := localRequiredNode(parsed.raw, "minMiddleAmount")
			if middleErr != nil {
				return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
			}
			minimumLexeme = middleNode.rawNumber
			minimumValue, parseErr := strconv.ParseFloat(minimumLexeme, 64)
			if parseErr != nil || math.IsNaN(minimumValue) || math.IsInf(minimumValue, 0) || minimumValue <= 0 {
				return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
			}
			state, _, stateErr := localFindProgramAddress([][]byte{[]byte("STATE_SOURCE"), mustLocalHexBytes(orderHash), localWriteUint16LE(2)}, bridgeSolanaSwiftProgram)
			if stateErr != nil {
				return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
			}
			sourceURL = localSourceSwapURL(endpoint, "solana", [][2]string{
				{"minMiddleAmount", strconv.FormatFloat(minimumValue, 'g', -1, 64)},
				{"middleToken", facts.sourceUSDCAddress},
				{"userWallet", normalizedContext.SwapperAddress},
				{"slippageBps", strconv.FormatUint(quote.SlippageBps, 10)},
				{"fromToken", facts.sourceTokenAddress},
				{"amountIn64", quote.AmountIn},
				{"depositMode", "SWIFT"},
				{"fillMaxAccounts", "false"},
				{"chainName", facts.sourceName},
				{"userLedger", state},
				{"sdkVersion", localMayanOracleSDKVersion},
			})
		}
		body, root, fetchErr := localFetchSourceSwap(ctx, runtime, sourceURL)
		if fetchErr != nil {
			return MayanSwiftV2SourceSwapPlan{}, fetchErr
		}
		state, stateToken, stateErr := "", "", error(nil)
		if facts.sourceChainID == bridgeSolanaChainID {
			state, _, stateErr = localFindProgramAddress([][]byte{[]byte("STATE_SOURCE"), mustLocalHexBytes(orderHash), localWriteUint16LE(2)}, bridgeSolanaSwiftProgram)
			if stateErr == nil {
				stateToken, stateErr = localAssociatedTokenAddress(state, facts.sourceUSDCAddress, true)
			}
		}
		if stateErr != nil {
			return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
		}
		validatedSwap, validateErr := localValidateSourceSwapEnvelope(quote, facts, root, state, stateToken, normalizedContext.SwapperAddress, parsed.minimumIntermediateAmount)
		if validateErr != nil {
			return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
		}
		validatedSwap.RawResponseSHA256 = localSHA256Hex([]byte(body))
		validatedSwap.RawProviderSourceSwapJSON = body
		sourceSwap = validatedSwap
	}
	planHashValue, err := localPlanHash(binding, sourceSwap)
	if err != nil {
		return MayanSwiftV2SourceSwapPlan{}, localError(BridgeLocalPlanInvalid)
	}
	return MayanSwiftV2SourceSwapPlan{
		PlanKind: "mayan-swift-v2-local-source-swap", ProviderID: "mayan-swift-v2", CapabilityID: facts.capabilityID,
		SourceChainID: facts.sourceChainID, DestinationChainID: facts.destinationChainID,
		SourceTokenDeploymentID: facts.sourceTokenDeployment, DestinationTokenDeploymentID: facts.destinationTokenDeployment,
		QuoteID: quote.QuoteID, RawQuoteSHA256: rawQuoteSHA256, OrderNonce: normalizedContext.OrderNonce,
		SwapperAddress: normalizedContext.SwapperAddress, DestinationAddress: normalizedContext.DestinationAddress,
		OrderHash: orderHash, QuoteBindingHash: binding, MinimumIntermediateAmount: parsed.minimumIntermediateAmount,
		SourceSwap: sourceSwap, PlanHash: planHashValue,
	}, nil
}

func localCloneSourceSwapPlan(plan MayanSwiftV2LocalSourceSwapPlan) MayanSwiftV2LocalSourceSwapPlan {
	copyPlan := plan
	copyPlan.AddressLookupTableAddresses = append([]string(nil), plan.AddressLookupTableAddresses...)
	if plan.Instructions != nil {
		copyPlan.Instructions = make([]MayanSwiftV2LocalSourceSwapInstruction, len(plan.Instructions))
		for index, instruction := range plan.Instructions {
			copyPlan.Instructions[index] = instruction
			if instruction.Accounts != nil {
				copyPlan.Instructions[index].Accounts = make([]MayanSwiftV2LocalSourceSwapInstructionAccount, len(instruction.Accounts))
				copy(copyPlan.Instructions[index].Accounts, instruction.Accounts)
			}
		}
	}
	return copyPlan
}

func localCloneSourceSwapPlanDTO(plan MayanSwiftV2SourceSwapPlan) MayanSwiftV2SourceSwapPlan {
	plan.SourceSwap = localCloneSourceSwapPlan(plan.SourceSwap)
	return plan
}

func localValidatePlan(request MayanSwiftV2LocalBuildRequest, facts bridgeDirection, parsed localParsedQuote, plan MayanSwiftV2SourceSwapPlan, rawQuoteSHA256, orderHash, binding, swapper, destination string) (MayanSwiftV2SourceSwapPlan, error) {
	if plan.PlanKind != "mayan-swift-v2-local-source-swap" || plan.ProviderID != "mayan-swift-v2" ||
		plan.CapabilityID != facts.capabilityID || plan.SourceChainID != facts.sourceChainID || plan.DestinationChainID != facts.destinationChainID ||
		plan.SourceTokenDeploymentID != facts.sourceTokenDeployment || plan.DestinationTokenDeploymentID != facts.destinationTokenDeployment ||
		plan.QuoteID != request.Quote.QuoteID || plan.RawQuoteSHA256 != rawQuoteSHA256 || plan.OrderNonce != request.OrderNonce ||
		plan.SwapperAddress != swapper || plan.DestinationAddress != destination || plan.OrderHash != orderHash || plan.QuoteBindingHash != binding ||
		plan.MinimumIntermediateAmount != parsed.minimumIntermediateAmount {
		return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
	}
	if facts.asset == "usdc" {
		if plan.SourceSwap.Kind != "none" || plan.SourceSwap.RouterAddress != "" || plan.SourceSwap.Calldata != "" || len(plan.SourceSwap.Instructions) != 0 || len(plan.SourceSwap.AddressLookupTableAddresses) != 0 || plan.SourceSwap.RawResponseSHA256 != "" || plan.SourceSwap.RawProviderSourceSwapJSON != "" {
			return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
		}
	} else {
		state, stateToken := "", ""
		var err error
		if facts.sourceChainID == bridgeSolanaChainID {
			state, _, err = localFindProgramAddress([][]byte{[]byte("STATE_SOURCE"), mustLocalHexBytes(orderHash), localWriteUint16LE(2)}, bridgeSolanaSwiftProgram)
			if err == nil {
				stateToken, err = localAssociatedTokenAddress(state, facts.sourceUSDCAddress, true)
			}
		}
		if err != nil || plan.SourceSwap.Kind == "none" {
			return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
		}
		sourceRoot, parseErr := parseBridgeJSON(plan.SourceSwap.RawProviderSourceSwapJSON)
		if parseErr != nil || sourceRoot == nil || sourceRoot.objectEntries == nil || sourceRoot.start != 0 || sourceRoot.end != len(plan.SourceSwap.RawProviderSourceSwapJSON) {
			return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
		}
		expected, validateErr := localValidateSourceSwapEnvelope(request.Quote, facts, sourceRoot, state, stateToken, swapper, parsed.minimumIntermediateAmount)
		if validateErr != nil {
			return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
		}
		if plan.SourceSwap.RawResponseSHA256 != localSHA256Hex([]byte(plan.SourceSwap.RawProviderSourceSwapJSON)) {
			return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
		}
		expected.RawResponseSHA256 = plan.SourceSwap.RawResponseSHA256
		expected.RawProviderSourceSwapJSON = plan.SourceSwap.RawProviderSourceSwapJSON
		if !reflect.DeepEqual(expected, plan.SourceSwap) {
			return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
		}
	}
	computedPlanHash, err := localPlanHash(binding, plan.SourceSwap)
	if err != nil || plan.PlanHash != computedPlanHash {
		return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
	}
	return localCloneSourceSwapPlanDTO(plan), nil
}
