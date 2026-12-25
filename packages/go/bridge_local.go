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

func localBuildSolanaInstructions(quote MayanSwiftV2Quote, facts bridgeDirection, plan MayanSwiftV2SourceSwapPlan, swapper, destination, minimumIntermediate string, cancelFee, refundFee, submitFee uint64, mode uint8, orderNonce string, raw *bridgeJSONNode, wallet *localSwapWallet) ([]MayanSwiftV2LocalSourceSwapInstruction, error) {
	state, stateToken, err := localStateAccounts(plan.OrderHash, facts)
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
			if value, present := bridgeObjectValue(raw, "suggestedPriorityFee"); present {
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
	remainder := plan.SourceSwap.Instructions[computeCount:]
	swapIndex := -1
	for index, instruction := range remainder {
		if instruction.ProgramID == bridgeSolanaJupiterV6 {
			swapIndex = index
			break
		}
	}
	if swapIndex < 1 || swapIndex != len(remainder)-1 || wallet == nil {
		return nil, errors.New("source swap")
	}
	instructions := append([]MayanSwiftV2LocalSourceSwapInstruction(nil), plan.SourceSwap.Instructions[:computeCount]...)
	for _, instruction := range remainder[:swapIndex] {
		instructions = append(instructions, localWrapCPIProxy(instruction))
	}
	instructions = append(instructions, remainder[swapIndex], localWrapCPIProxy(init))
	return append(instructions, wallet.checks(mustLocalUint64(quote.AmountIn))...), nil
}

// localBuildDependencies says whom a build relies on. withPrice says that it was compared with a
// price.
func localBuildDependencies(facts bridgeDirection, withPrice bool) []string {
	dependencies := make([]string, 0, len(facts.dependencies)+2)
	for _, dependency := range facts.dependencies {
		if dependency != "mayan-hosted-transaction-builder" {
			dependencies = append(dependencies, dependency)
		}
	}
	node, price := "configured-solana-rpc", "pyth-eurc-usd-price"
	if facts.sourceChainID == bridgeEthereumChainID {
		node, price = "configured-ethereum-rpc", "chainlink-eur-usd-price"
	}
	dependencies = append(dependencies, node)
	if withPrice {
		dependencies = append(dependencies, price)
	}
	if facts.sourceChainID == bridgeSolanaChainID && facts.asset != "usdc" {
		dependencies = append(dependencies, "lighthouse-assertions")
	}
	return dependencies
}

func localBuildLocalUnsigned(ctx context.Context, request MayanSwiftV2LocalBuildRequest, runtime *mayanSwiftV2LocalRuntime) (MayanSwiftV2LocalBuild, error) {
	if runtime == nil || runtime.client == nil {
		return MayanSwiftV2LocalBuild{}, bridgeError(BridgeLocalBuildInvalid)
	}
	quote, facts, parsed, err := localValidateRouteQuote(request.Quote, runtime.client.config.get().quoteValidity, runtime.clock, BridgeLocalBuildInvalid)
	if err != nil {
		return MayanSwiftV2LocalBuild{}, err
	}
	order, err := localReadOrder(MayanSwiftV2LocalContext{Quote: quote, SwapperAddress: request.SwapperAddress, DestinationAddress: request.DestinationAddress, OrderNonce: request.OrderNonce}, facts, parsed, runtime.client.config.get().quoteValidity, runtime.clock, BridgeLocalBuildInvalid)
	if err != nil {
		return MayanSwiftV2LocalBuild{}, err
	}
	swapper, destination, orderNonce := order.context.SwapperAddress, order.context.DestinationAddress, order.context.OrderNonce
	if request.MinimumSourceUsdcAmount != "" {
		minimum, err := parsePositiveUint64(request.MinimumSourceUsdcAmount, BridgeLocalBuildInvalid)
		if err != nil {
			return MayanSwiftV2LocalBuild{}, err
		}
		if mustLocalUint64(parsed.minimumIntermediateAmount) < minimum {
			return MayanSwiftV2LocalBuild{}, localStepError(localMinimumTooLow, BridgeLocalBuildInvalid)
		}
	}
	validatedPlan, err := localValidatePlan(order, facts, parsed, request.SourceSwapPlan)
	if err != nil {
		return MayanSwiftV2LocalBuild{}, bridgeError(BridgeLocalBuildInvalid)
	}
	rpc, err := localFetchSourceRPC(ctx, runtime, facts, validatedPlan, mustLocalUint64(quote.AmountIn), request.MinimumSourceUsdcAmount == "")
	if err != nil {
		return MayanSwiftV2LocalBuild{}, err
	}
	withPrice := rpc.Price != 0
	if withPrice {
		if err := localCheckMinimum(quote, parsed.minimumIntermediateAmount, rpc.Price); err != nil {
			return MayanSwiftV2LocalBuild{}, localStepError(err, BridgeLocalBuildInvalid)
		}
	}
	var transaction MayanSwiftV2UnsignedTransaction
	if facts.sourceChainID == bridgeEthereumChainID {
		data, buildErr := localBuildEVMOrderCall(quote, facts, validatedPlan, swapper, destination, parsed.minimumIntermediateAmount, parsed.cancelFee, parsed.refundFee, parsed.mode, orderNonce)
		if buildErr != nil {
			return MayanSwiftV2LocalBuild{}, bridgeError(BridgeLocalBuildInvalid)
		}
		transaction = MayanSwiftV2UnsignedTransaction{Kind: "evm-unsigned-transaction", ChainID: bridgeEthereumChainID, From: swapper, To: bridgeEthereumForwarder, Data: data, Value: "0"}
	} else {
		instructions, buildErr := localBuildSolanaInstructions(quote, facts, validatedPlan, swapper, destination, parsed.minimumIntermediateAmount, parsed.cancelFee, parsed.refundFee, parsed.submitFee, parsed.mode, orderNonce, parsed.raw, rpc.Wallet)
		if buildErr != nil || rpc.RecentBlockhash == "" {
			return MayanSwiftV2LocalBuild{}, bridgeError(BridgeLocalBuildInvalid)
		}
		encoded, buildErr := localCompileSolanaV0(swapper, rpc.RecentBlockhash, instructions, rpc.LookupTables)
		if buildErr != nil {
			return MayanSwiftV2LocalBuild{}, localStepError(buildErr, BridgeLocalBuildInvalid)
		}
		transaction = MayanSwiftV2UnsignedTransaction{Kind: "solana-v0-unsigned-transaction", ChainID: bridgeSolanaChainID, FeePayer: swapper, TransactionBase64: encoded}
	}
	return MayanSwiftV2LocalBuild{
		BuildKind: "mayan-swift-v2-local-unsigned", ProviderID: "mayan-swift-v2", CapabilityID: facts.capabilityID,
		Quote: cloneBridgeQuote(quote), SourceChainID: facts.sourceChainID, DestinationChainID: facts.destinationChainID,
		SourceSwapPlan: localCloneSourceSwapPlanDTO(validatedPlan), Transaction: transaction, Allowance: bridgeAllowance(facts, swapper, quote.AmountIn),
		Construction: MayanSwiftV2LocalConstruction{Mode: "local", ReferenceCommit: localMayanReferenceCommit, OrderNonce: orderNonce, OrderHash: order.orderHash, MinimumIntermediateAmount: parsed.minimumIntermediateAmount, EffectiveDependencies: localBuildDependencies(facts, withPrice), SourceRPCEvidence: rpc.Evidence},
		Validation:   MayanSwiftV2LocalBuildValidation{Level: "local-structural", QuoteSignatureLocallyVerified: false, PlanBindingLocallyVerified: true, TransactionBytesLocallyConstructed: true, SettlementLocallyVerified: false},
	}, nil
}
