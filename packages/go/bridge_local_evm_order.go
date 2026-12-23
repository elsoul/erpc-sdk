package erpc

// The EVM call that creates an order.

import (
	"errors"
	"strconv"
)

func localBuildEVMOrderCall(quote MayanSwiftV2Quote, facts bridgeDirection, plan MayanSwiftV2SourceSwapPlan, swapper, destination, minimumIntermediate string, cancelFee, refundFee uint64, mode uint8, orderNonce string) (string, error) {
	destinationMinimum, err := strconv.ParseUint(quote.MinimumAmountOut, 10, 64)
	if err != nil || destinationMinimum == 0 {
		return "", errors.New("order")
	}
	deadline, err := strconv.ParseUint(quote.Deadline, 10, 64)
	if err != nil || deadline == 0 {
		return "", errors.New("order")
	}
	swapperBytes, err := localNativeAddressBytes(swapper, facts.sourceChainID)
	if err != nil {
		return "", err
	}
	destinationBytes, err := localNativeAddressBytes(destination, facts.destinationChainID)
	if err != nil {
		return "", err
	}
	destinationTokenBytes, err := localNativeAddressBytes(facts.destinationTokenAddress, facts.destinationChainID)
	if err != nil {
		return "", err
	}
	random, err := localSwiftRandom(quote.QuoteID, orderNonce)
	if err != nil {
		return "", err
	}
	orderWords := [][]byte{
		localWordUint(1), swapperBytes, destinationBytes, localWordUint(uint64(facts.destinationWormholeChainID)), make([]byte, 32), destinationTokenBytes,
		localWordUint(destinationMinimum), localWordUint(0), localWordUint(cancelFee), localWordUint(refundFee), localWordUint(deadline), make([]byte, 32), localWordUint(uint64(mode)), random,
	}
	amountIn, err := strconv.ParseUint(quote.AmountIn, 10, 64)
	if err != nil || amountIn == 0 {
		return "", errors.New("amount")
	}
	swiftHead := [][]byte{}
	sourceUSDCWord, err := localWordAddress(facts.sourceUSDCAddress)
	if err != nil {
		return "", err
	}
	swiftHead = append(swiftHead, sourceUSDCWord, localWordUint(amountIn))
	swiftHead = append(swiftHead, orderWords...)
	swiftCall := localConcat([]byte{0xa3, 0xa3, 0x08, 0x34}, localEncodeABIWithDynamics(swiftHead, [][]byte{{}}))
	if plan.SourceSwap.Kind == "none" {
		swiftTarget, err := localWordAddress(facts.swiftContract)
		if err != nil {
			return "", err
		}
		outerHead := [][]byte{sourceUSDCWord, localWordUint(amountIn), localWordUint(0), localWordUint(0), localWordUint(0), make([]byte, 32), make([]byte, 32), swiftTarget}
		outer := localEncodeABIWithDynamics(outerHead, [][]byte{swiftCall})
		return "0xe4269fc4" + localBytesToHex(outer), nil
	}
	if plan.SourceSwap.Kind != "evm-router" {
		return "", errors.New("plan")
	}
	routerData, err := localCanonicalHexBytes(plan.SourceSwap.Calldata, false)
	if err != nil || len(routerData) > localMaxRouterCalldataBytes {
		return "", errors.New("router")
	}
	minimum, err := strconv.ParseUint(minimumIntermediate, 10, 64)
	if err != nil || minimum == 0 {
		return "", errors.New("minimum")
	}
	routerAddress, err := localWordAddress(plan.SourceSwap.RouterAddress)
	if err != nil {
		return "", err
	}
	middleAddress, err := localWordAddress(facts.sourceUSDCAddress)
	if err != nil {
		return "", err
	}
	swiftAddress, err := localWordAddress(facts.swiftContract)
	if err != nil {
		return "", err
	}
	sourceTokenAddress, err := localWordAddress(facts.sourceTokenAddress)
	if err != nil {
		return "", err
	}
	routerOffset := uint64(13 * 32)
	swiftOffset := routerOffset + 32 + uint64(len(localPad32(routerData)))
	outerHead := [][]byte{
		sourceTokenAddress, localWordUint(amountIn), localWordUint(0), localWordUint(0), localWordUint(0), make([]byte, 32), make([]byte, 32), routerAddress, localWordUint(routerOffset), middleAddress, localWordUint(minimum), swiftAddress, localWordUint(swiftOffset),
	}
	outer := localConcat(append(append(outerHead, localEncodeABIBytes(routerData)), localEncodeABIBytes(swiftCall))...)
	return "0x30dedc57" + localBytesToHex(outer), nil
}
