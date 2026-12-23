package erpc

// The bridge_local files contain the explicit Mayan Swift v2 local
// unsigned-construction path. It is deliberately separate from the hosted
// provider adapter: local builds use only caller-configured source RPC and
// anonymous read-only source-swap data, never the hosted /build endpoint.
// This file puts the unsigned transaction together, and the bridge_local_*.go
// files beside it hold the steps before that.

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
)

func localBuildSolanaInstructions(quote MayanSwiftV2Quote, facts bridgeDirection, plan MayanSwiftV2SourceSwapPlan, swapper, destination, minimumIntermediate string, cancelFee, refundFee, submitFee uint64, mode uint8, orderNonce string, raw *bridgeJSONNode) ([]MayanSwiftV2LocalSourceSwapInstruction, error) {
	orderHash, err := localOrderHash(quote, facts, swapper, destination, orderNonce, cancelFee, refundFee, mode)
	if err != nil {
		return nil, err
	}
	state, _, err := localFindProgramAddress([][]byte{[]byte("STATE_SOURCE"), mustLocalHexBytes(orderHash), localWriteUint16LE(2)}, bridgeSolanaSwiftProgram)
	if err != nil {
		return nil, err
	}
	stateToken, err := localAssociatedTokenAddress(state, facts.sourceUSDCAddress, true)
	if err != nil {
		return nil, err
	}
	init, err := localMakeSwiftInitInstruction(quote, facts, swapper, destination, state, stateToken, minimumIntermediate, cancelFee, refundFee, submitFee, mode, orderNonce)
	if err != nil {
		return nil, err
	}
	if facts.asset == "usdc" {
		instructions := make([]MayanSwiftV2LocalSourceSwapInstruction, 0, 4)
		if raw != nil {
			if value, present := localObjectValue(raw, "suggestedPriorityFee"); present {
				if number, ok := value.(json.Number); ok && number.String() != "" {
					priority, parseErr := strconv.ParseUint(number.String(), 10, 64)
					if parseErr == nil && priority > 0 {
						if priority > 100_000 {
							return nil, errors.New("compute")
						}
						instructions = append(instructions, localMakeComputeUnitPriceInstruction(priority))
					}
				}
			}
		}
		stateATA, err := localMakeATAInstruction(swapper, state, facts.sourceUSDCAddress, true)
		if err != nil {
			return nil, err
		}
		traderATA, err := localAssociatedTokenAddress(swapper, facts.sourceUSDCAddress, false)
		if err != nil {
			return nil, err
		}
		instructions = append(instructions, localWrapCPIProxy(stateATA), localWrapCPIProxy(localMakeSPLTransferInstruction(traderATA, stateToken, swapper, mustLocalUint64(quote.AmountIn))), localWrapCPIProxy(init))
		return instructions, nil
	}
	if plan.SourceSwap.Kind != "solana-jupiter-v6" {
		return nil, errors.New("plan")
	}
	computeCount := 0
	for computeCount < len(plan.SourceSwap.Instructions) && plan.SourceSwap.Instructions[computeCount].ProgramID == localSolanaComputeBudgetProgram {
		computeCount++
	}
	for _, instruction := range plan.SourceSwap.Instructions[:computeCount] {
		if instruction.ProgramID != localSolanaComputeBudgetProgram {
			return nil, errors.New("source swap")
		}
	}
	remainder := plan.SourceSwap.Instructions[computeCount:]
	swapIndex := -1
	for index, instruction := range remainder {
		if instruction.ProgramID == bridgeSolanaJupiterV6 {
			swapIndex = index
			break
		}
	}
	if swapIndex < 1 || swapIndex != len(remainder)-1 {
		return nil, errors.New("source swap")
	}
	instructions := append([]MayanSwiftV2LocalSourceSwapInstruction(nil), plan.SourceSwap.Instructions[:computeCount]...)
	for _, instruction := range remainder[:swapIndex] {
		instructions = append(instructions, localWrapCPIProxy(instruction))
	}
	instructions = append(instructions, remainder[swapIndex], localWrapCPIProxy(init))
	return instructions, nil
}

func localBuildDependencies(facts bridgeDirection) []string {
	dependencies := make([]string, 0, len(facts.dependencies)+1)
	for _, dependency := range facts.dependencies {
		if dependency != "mayan-hosted-transaction-builder" {
			dependencies = append(dependencies, dependency)
		}
	}
	if facts.sourceChainID == bridgeEthereumChainID {
		dependencies = append(dependencies, "configured-ethereum-rpc")
	} else {
		dependencies = append(dependencies, "configured-solana-rpc")
	}
	return dependencies
}

func localBuildLocalUnsigned(ctx context.Context, request MayanSwiftV2LocalBuildRequest, runtime *mayanSwiftV2LocalRuntime, clock func() int64) (MayanSwiftV2LocalBuild, error) {
	if runtime == nil || runtime.client == nil {
		return MayanSwiftV2LocalBuild{}, localError(BridgeLocalBuildInvalid)
	}
	quote, facts, parsed, err := localValidateRouteQuote(request.Quote, runtime.client.config.get().quoteValidity, clock)
	if err != nil {
		return MayanSwiftV2LocalBuild{}, localError(BridgeLocalBuildInvalid)
	}
	request.Quote = quote
	normalizedContext, err := localNormalizeContextAddresses(MayanSwiftV2LocalContext{Quote: quote, SwapperAddress: request.SwapperAddress, DestinationAddress: request.DestinationAddress, OrderNonce: request.OrderNonce}, facts)
	if err != nil {
		return MayanSwiftV2LocalBuild{}, localError(BridgeLocalBuildInvalid)
	}
	request.SwapperAddress, request.DestinationAddress, request.OrderNonce = normalizedContext.SwapperAddress, normalizedContext.DestinationAddress, normalizedContext.OrderNonce
	deadline, err := strconv.ParseUint(quote.Deadline, 10, 64)
	if err != nil {
		return MayanSwiftV2LocalBuild{}, localError(BridgeLocalBuildInvalid)
	}
	if err := localValidateDestinationMinimumCompatibility(quote.MinimumAmountOut); err != nil {
		return MayanSwiftV2LocalBuild{}, localError(BridgeLocalBuildInvalid)
	}
	if err := localQuoteDeadlineValid(clock, deadline, runtime.client.config.get().quoteValidity); err != nil {
		return MayanSwiftV2LocalBuild{}, err
	}
	rawQuoteSHA256 := localSHA256Hex([]byte(quote.RawSignedQuoteJSON))
	orderHash, err := localOrderHash(quote, facts, request.SwapperAddress, request.DestinationAddress, request.OrderNonce, parsed.cancelFee, parsed.refundFee, parsed.mode)
	if err != nil {
		return MayanSwiftV2LocalBuild{}, localError(BridgeLocalBuildInvalid)
	}
	binding, err := localQuoteBindingHash(facts, quote, rawQuoteSHA256, request.OrderNonce, request.SwapperAddress, request.DestinationAddress)
	if err != nil {
		return MayanSwiftV2LocalBuild{}, localError(BridgeLocalBuildInvalid)
	}
	validatedPlan, err := localValidatePlan(request, facts, parsed, request.SourceSwapPlan, rawQuoteSHA256, orderHash, binding, request.SwapperAddress, request.DestinationAddress)
	if err != nil {
		return MayanSwiftV2LocalBuild{}, localError(BridgeLocalBuildInvalid)
	}
	rpc, err := localFetchSourceRPC(ctx, runtime, facts, validatedPlan)
	if err != nil {
		return MayanSwiftV2LocalBuild{}, err
	}
	var transaction MayanSwiftV2UnsignedTransaction
	if facts.sourceChainID == bridgeEthereumChainID {
		data, buildErr := localBuildEVMOrderCall(quote, facts, validatedPlan, request.SwapperAddress, request.DestinationAddress, parsed.minimumIntermediateAmount, parsed.cancelFee, parsed.refundFee, parsed.mode, request.OrderNonce)
		if buildErr != nil {
			return MayanSwiftV2LocalBuild{}, localError(BridgeLocalBuildInvalid)
		}
		transaction = MayanSwiftV2UnsignedTransaction{Kind: "evm-unsigned-transaction", ChainID: bridgeEthereumChainID, From: request.SwapperAddress, To: bridgeEthereumForwarder, Data: data, Value: "0"}
	} else {
		instructions, buildErr := localBuildSolanaInstructions(quote, facts, validatedPlan, request.SwapperAddress, request.DestinationAddress, parsed.minimumIntermediateAmount, parsed.cancelFee, parsed.refundFee, parsed.submitFee, parsed.mode, request.OrderNonce, parsed.raw)
		if buildErr != nil || rpc.RecentBlockhash == "" {
			return MayanSwiftV2LocalBuild{}, localError(BridgeLocalBuildInvalid)
		}
		encoded, buildErr := localCompileSolanaV0(request.SwapperAddress, rpc.RecentBlockhash, instructions, rpc.LookupTables)
		if buildErr != nil {
			return MayanSwiftV2LocalBuild{}, localError(BridgeLocalBuildInvalid)
		}
		transaction = MayanSwiftV2UnsignedTransaction{Kind: "solana-v0-unsigned-transaction", ChainID: bridgeSolanaChainID, FeePayer: request.SwapperAddress, TransactionBase64: encoded}
	}
	var allowance *MayanSwiftV2Allowance
	if facts.sourceChainID == bridgeEthereumChainID {
		allowance = &MayanSwiftV2Allowance{TokenDeploymentID: facts.sourceTokenDeployment, TokenAddress: facts.sourceTokenAddress, Owner: request.SwapperAddress, Spender: bridgeEthereumForwarder, RequiredAmount: quote.AmountIn}
	}
	return MayanSwiftV2LocalBuild{
		BuildKind: "mayan-swift-v2-local-unsigned", ProviderID: "mayan-swift-v2", CapabilityID: facts.capabilityID,
		Quote: cloneBridgeQuote(quote), SourceChainID: facts.sourceChainID, DestinationChainID: facts.destinationChainID,
		SourceSwapPlan: localCloneSourceSwapPlanDTO(validatedPlan), Transaction: transaction, Allowance: allowance,
		Construction: MayanSwiftV2LocalConstruction{Mode: "local", ReferenceCommit: localMayanReferenceCommit, OrderNonce: request.OrderNonce, OrderHash: orderHash, MinimumIntermediateAmount: parsed.minimumIntermediateAmount, EffectiveDependencies: localBuildDependencies(facts), SourceRPCEvidence: rpc.Evidence},
		Validation:   MayanSwiftV2LocalBuildValidation{Level: "local-structural", QuoteSignatureLocallyVerified: false, PlanBindingLocallyVerified: true, TransactionBytesLocallyConstructed: true, SettlementLocallyVerified: false},
	}, nil
}
