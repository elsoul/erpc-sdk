package erpc

// Preparing a source-swap plan, and checking the plan a caller hands back.

import (
	"context"
	"encoding/hex"
	"errors"
	"math"
	"net/url"
	"reflect"
	"strconv"
)

func localValidateSourceSwapEnvelope(quote MayanSwiftV2Quote, facts bridgeDirection, root *bridgeJSONNode, stateAddress, stateTokenAccount, swapper, minimumIntermediate string) (MayanSwiftV2LocalSourceSwapPlan, error) {
	if facts.asset == "usdc" {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("direct source swap")
	}
	if facts.sourceChainID == bridgeEthereumChainID {
		if !localExactObjectKeys(root, "swapRouterAddress", "swapRouterCalldata") {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
		routerValue, err := bridgeProviderString(root, "swapRouterAddress", false)
		if err != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, err
		}
		router, err := normalizeEVMAddress(routerValue, BridgeLocalPlanInvalid)
		if err != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, err
		}
		if quote.SourceSwap.RouterAddress == nil || *quote.SourceSwap.RouterAddress != router || quote.SourceSwap.RouterKind == nil || *quote.SourceSwap.RouterKind != "provider-selected-evm" {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
		// A token as the router could take what the wallet once allowed the forwarder to spend.
		if router == facts.sourceTokenAddress || router == facts.sourceUSDCAddress {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
		calldataValue, err := bridgeProviderString(root, "swapRouterCalldata", false)
		if err != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, err
		}
		calldata, err := localCanonicalHexBytes(calldataValue)
		if err != nil || len(calldata) < 4 || len(calldata) > localMaxRouterCalldataBytes {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
		return MayanSwiftV2LocalSourceSwapPlan{Kind: "evm-router", RouterAddress: router, Calldata: "0x" + hex.EncodeToString(calldata), RawResponseSHA256: "", RawProviderSourceSwapJSON: ""}, nil
	}
	if value, present := bridgeObjectValue(root, "tokenLedgerInstruction"); present && value != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	compute, err := localInstructionsFromNode(root, "computeBudgetInstructions")
	if err != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, err
	}
	setup, err := localInstructionsFromNode(root, "setupInstructions")
	if err != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, err
	}
	swapNode, err := bridgeRequiredNode(root, "swapInstruction")
	if err != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	if value, present := bridgeObjectValue(root, "cleanupInstruction"); present && value != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	otherNode, err := bridgeRequiredNode(root, "otherInstructions")
	if err != nil || otherNode.arrayItems == nil || len(otherNode.arrayItems) != 0 {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	if value, present := bridgeObjectValue(root, "simulationError"); present && value != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	if value, present := bridgeObjectValue(root, "separateSwapTx"); present && value != false && value != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	if value, present := bridgeObjectValue(root, "jito"); present && value != false && value != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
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
	if err := localValidateJupiterInstruction(swap, facts, quote, stateTokenAccount, swapper, minimumIntermediate); err != nil {
		return MayanSwiftV2LocalSourceSwapPlan{}, err
	}
	altNode, err := bridgeRequiredNode(root, "addressLookupTableAddresses")
	if err != nil || altNode.arrayItems == nil || len(altNode.arrayItems) > localMaxLookupTables {
		return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
	}
	alts := make([]string, len(altNode.arrayItems))
	for index, item := range altNode.arrayItems {
		alts[index] = localScalarString(item)
		if !isCanonicalSolanaAddress(alts[index]) {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
	}
	if value, present := bridgeObjectValue(root, "prioritizationFeeLamports"); present {
		if err := localSafeRawInteger(value, 0, math.MaxInt64); err != nil {
			return MayanSwiftV2LocalSourceSwapPlan{}, errors.New("source swap")
		}
	}
	if value, present := bridgeObjectValue(root, "computeUnitLimit"); present {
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

func localPrepareSourceSwap(ctx context.Context, runtime *mayanSwiftV2LocalRuntime, contextValue MayanSwiftV2LocalContext) (MayanSwiftV2SourceSwapPlan, error) {
	if runtime == nil || runtime.client == nil {
		return MayanSwiftV2SourceSwapPlan{}, bridgeError(BridgeLocalPlanInvalid)
	}
	quote, facts, parsed, err := localValidateRouteQuote(contextValue.Quote, runtime.client.config.get().quoteValidity, runtime.clock, BridgeLocalPlanInvalid)
	if err != nil {
		return MayanSwiftV2SourceSwapPlan{}, err
	}
	contextValue.Quote = quote
	order, err := localReadOrder(contextValue, facts, parsed, runtime.client.config.get().quoteValidity, runtime.clock, BridgeLocalPlanInvalid)
	if err != nil {
		return MayanSwiftV2SourceSwapPlan{}, err
	}
	sourceSwap := MayanSwiftV2LocalSourceSwapPlan{Kind: "none"}
	if facts.asset != "usdc" {
		sourceSwapEndpoint := ""
		if runtime.client.config.get().localBuild != nil {
			sourceSwapEndpoint = runtime.client.config.get().localBuild.SourceSwapEndpoint
		}
		endpoint, err := localEndpointURL(sourceSwapEndpoint)
		if err != nil {
			return MayanSwiftV2SourceSwapPlan{}, bridgeError(BridgeLocalPlanInvalid)
		}
		var sourceURL *url.URL
		state, stateToken := "", ""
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
			minimumValue, middleErr := bridgeProviderNumber(parsed.raw, "minMiddleAmount")
			if middleErr != nil || minimumValue <= 0 {
				return MayanSwiftV2SourceSwapPlan{}, bridgeError(BridgeLocalPlanInvalid)
			}
			state, stateToken, err = localStateAccounts(order.orderHash, facts)
			if err != nil {
				return MayanSwiftV2SourceSwapPlan{}, bridgeError(BridgeLocalPlanInvalid)
			}
			sourceURL = localSourceSwapURL(endpoint, "solana", [][2]string{
				{"minMiddleAmount", strconv.FormatFloat(minimumValue, 'g', -1, 64)},
				{"middleToken", facts.sourceUSDCAddress},
				{"userWallet", order.context.SwapperAddress},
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
		validatedSwap, validateErr := localValidateSourceSwapEnvelope(quote, facts, root, state, stateToken, order.context.SwapperAddress, parsed.minimumIntermediateAmount)
		if validateErr != nil {
			return MayanSwiftV2SourceSwapPlan{}, bridgeError(BridgeLocalPlanInvalid)
		}
		validatedSwap.RawResponseSHA256 = localSHA256Hex([]byte(body))
		validatedSwap.RawProviderSourceSwapJSON = body
		sourceSwap = validatedSwap
	}
	planHashValue, err := localPlanHash(order.quoteBindingHash, sourceSwap)
	if err != nil {
		return MayanSwiftV2SourceSwapPlan{}, bridgeError(BridgeLocalPlanInvalid)
	}
	return MayanSwiftV2SourceSwapPlan{
		PlanKind: "mayan-swift-v2-local-source-swap", ProviderID: "mayan-swift-v2", CapabilityID: facts.capabilityID,
		SourceChainID: facts.sourceChainID, DestinationChainID: facts.destinationChainID,
		SourceTokenDeploymentID: facts.sourceTokenDeployment, DestinationTokenDeploymentID: facts.destinationTokenDeployment,
		QuoteID: quote.QuoteID, RawQuoteSHA256: order.rawQuoteSHA256, OrderNonce: order.context.OrderNonce,
		SwapperAddress: order.context.SwapperAddress, DestinationAddress: order.context.DestinationAddress,
		OrderHash: order.orderHash, QuoteBindingHash: order.quoteBindingHash, MinimumIntermediateAmount: parsed.minimumIntermediateAmount,
		SourceSwap: sourceSwap, PlanHash: planHashValue,
	}, nil
}

// localCloneSourceSwapPlan also gives every empty list one form, so that JSON has the keys of the
// contract, and two copies can be compared.
func localCloneSourceSwapPlan(plan MayanSwiftV2LocalSourceSwapPlan) MayanSwiftV2LocalSourceSwapPlan {
	copyPlan := plan
	copyPlan.AddressLookupTableAddresses = append([]string(nil), plan.AddressLookupTableAddresses...)
	if plan.Kind == "solana-jupiter-v6" && len(plan.AddressLookupTableAddresses) == 0 {
		copyPlan.AddressLookupTableAddresses = []string{}
	}
	copyPlan.Instructions = append([]MayanSwiftV2LocalSourceSwapInstruction(nil), plan.Instructions...)
	for index, instruction := range plan.Instructions {
		copyPlan.Instructions[index].Accounts = append([]MayanSwiftV2LocalSourceSwapInstructionAccount{}, instruction.Accounts...)
	}
	return copyPlan
}

func localCloneSourceSwapPlanDTO(plan MayanSwiftV2SourceSwapPlan) MayanSwiftV2SourceSwapPlan {
	plan.SourceSwap = localCloneSourceSwapPlan(plan.SourceSwap)
	return plan
}

func localValidatePlan(order localOrder, facts bridgeDirection, parsed localParsedQuote, plan MayanSwiftV2SourceSwapPlan) (MayanSwiftV2SourceSwapPlan, error) {
	if plan.PlanKind != "mayan-swift-v2-local-source-swap" || plan.ProviderID != "mayan-swift-v2" ||
		plan.CapabilityID != facts.capabilityID || plan.SourceChainID != facts.sourceChainID || plan.DestinationChainID != facts.destinationChainID ||
		plan.SourceTokenDeploymentID != facts.sourceTokenDeployment || plan.DestinationTokenDeploymentID != facts.destinationTokenDeployment ||
		plan.QuoteID != order.context.Quote.QuoteID || plan.RawQuoteSHA256 != order.rawQuoteSHA256 || plan.OrderNonce != order.context.OrderNonce ||
		plan.SwapperAddress != order.context.SwapperAddress || plan.DestinationAddress != order.context.DestinationAddress || plan.OrderHash != order.orderHash || plan.QuoteBindingHash != order.quoteBindingHash ||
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
			state, stateToken, err = localStateAccounts(order.orderHash, facts)
		}
		if err != nil || plan.SourceSwap.Kind == "none" {
			return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
		}
		sourceRoot, parseErr := parseBridgeJSON(plan.SourceSwap.RawProviderSourceSwapJSON)
		if parseErr != nil || sourceRoot == nil || sourceRoot.objectEntries == nil || sourceRoot.start != 0 || sourceRoot.end != len(plan.SourceSwap.RawProviderSourceSwapJSON) {
			return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
		}
		expected, validateErr := localValidateSourceSwapEnvelope(order.context.Quote, facts, sourceRoot, state, stateToken, order.context.SwapperAddress, parsed.minimumIntermediateAmount)
		if validateErr != nil {
			return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
		}
		if plan.SourceSwap.RawResponseSHA256 != localSHA256Hex([]byte(plan.SourceSwap.RawProviderSourceSwapJSON)) {
			return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
		}
		expected.RawResponseSHA256 = plan.SourceSwap.RawResponseSHA256
		expected.RawProviderSourceSwapJSON = plan.SourceSwap.RawProviderSourceSwapJSON
		if !reflect.DeepEqual(localCloneSourceSwapPlan(expected), localCloneSourceSwapPlan(plan.SourceSwap)) {
			return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
		}
	}
	computedPlanHash, err := localPlanHash(order.quoteBindingHash, plan.SourceSwap)
	if err != nil || plan.PlanHash != computedPlanHash {
		return MayanSwiftV2SourceSwapPlan{}, errors.New("plan")
	}
	return localCloneSourceSwapPlanDTO(plan), nil
}
