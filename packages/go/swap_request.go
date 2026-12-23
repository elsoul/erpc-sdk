package erpc

// Limits and patterns for swap input, and the checks that turn a caller's
// request into a normalized one.

import (
	"encoding/json"
	"errors"
	"math"
	"math/big"
	"regexp"
	"strings"
)

var (
	uint256Max                = new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 256), big.NewInt(1))
	uint112Max                = new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 112), big.NewInt(1))
	uint32Max                 = new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 32), big.NewInt(1))
	uint256DecimalPattern     = regexp.MustCompile(`^[1-9][0-9]*$`)
	nonNegativeDecimalPattern = regexp.MustCompile(`^(0|[1-9][0-9]*)$`)
	hexBytesPattern           = regexp.MustCompile(`^0x[0-9a-fA-F]*$`)
	hexQuantityPattern        = regexp.MustCompile(`^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$`)
	evmAddressPattern         = regexp.MustCompile(`^0x[0-9a-fA-F]{40}$`)
	opaqueIDPattern           = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]*$`)
)

const (
	factoryGetPairSelector      = "0xe6a43905"
	pairFactorySelector         = "0xc45a0155"
	pairToken0Selector          = "0x0dfe1681"
	pairToken1Selector          = "0xd21220a7"
	pairGetReservesSelector     = "0x0902f1ac"
	routerFactorySelector       = "0xc45a0155"
	routerGetAmountsOutSelector = "0xd06ca61f"
	erc20AllowanceSelector      = "0xdd62ed3e"
)

func normalizeSwapRequest(request ExactInputQuoteRequest) (normalizedSwapRequest, error) {
	for _, value := range []string{
		request.ChainID,
		request.PoolDefinitionID,
		request.InputTokenDeploymentID,
		request.OutputTokenDeploymentID,
		request.AmountIn,
	} {
		if value == "" || strings.TrimSpace(value) != value {
			return normalizedSwapRequest{}, swapDomainError(SwapQuoteInvalidArgument)
		}
	}
	for _, value := range []string{request.PoolDefinitionID, request.InputTokenDeploymentID, request.OutputTokenDeploymentID} {
		if !opaqueIDPattern.MatchString(value) {
			return normalizedSwapRequest{}, swapDomainError(SwapQuoteInvalidArgument)
		}
	}
	freshness, err := normalizeSwapFreshness(request.Freshness)
	if err != nil {
		return normalizedSwapRequest{}, err
	}
	amountIn, err := parseSwapAmount(request.AmountIn)
	if err != nil {
		return normalizedSwapRequest{}, err
	}
	if !isKnownDexChain(request.ChainID) {
		return normalizedSwapRequest{}, swapDomainError(SwapQuoteUnsupportedChain)
	}
	pool, ok := GetPoolDefinition(request.PoolDefinitionID)
	if !ok {
		return normalizedSwapRequest{}, swapDomainError(SwapQuoteUnknownPool)
	}
	if pool.ChainID != request.ChainID {
		return normalizedSwapRequest{}, swapDomainError(SwapQuoteChainMismatch)
	}
	if pool.Status != "active" {
		return normalizedSwapRequest{}, swapDomainError(SwapQuoteInvalidPoolState)
	}
	dex, ok := GetDexDeployment(pool.DexDeploymentID)
	if !ok || dex.Status != "active" {
		return normalizedSwapRequest{}, swapDomainError(SwapQuoteInvalidPoolState)
	}
	input, ok := TokenDeploymentByID(request.InputTokenDeploymentID)
	if !ok {
		return normalizedSwapRequest{}, swapDomainError(SwapQuoteUnknownToken)
	}
	output, ok := TokenDeploymentByID(request.OutputTokenDeploymentID)
	if !ok {
		return normalizedSwapRequest{}, swapDomainError(SwapQuoteUnknownToken)
	}
	if string(input.ChainID) != request.ChainID || string(output.ChainID) != request.ChainID {
		return normalizedSwapRequest{}, swapDomainError(SwapQuoteChainMismatch)
	}
	for _, token := range []TokenDeployment{input, output} {
		if token.Status != TokenStatusActive {
			return normalizedSwapRequest{}, swapDomainError(SwapQuoteTokenNotActive)
		}
	}
	for _, token := range []TokenDeployment{input, output} {
		if token.Standard != TokenStandardERC20 && token.Standard != TokenStandardSPLToken {
			return normalizedSwapRequest{}, swapDomainError(SwapQuoteUnsupportedStandard)
		}
	}
	if request.InputTokenDeploymentID == request.OutputTokenDeploymentID ||
		!sameUnorderedPair(request.InputTokenDeploymentID, request.OutputTokenDeploymentID, pool.Token0DeploymentID, pool.Token1DeploymentID) {
		return normalizedSwapRequest{}, swapDomainError(SwapQuotePoolTokenMismatch)
	}
	if pool.Adapter.Kind != supportedQuoteAdapter || dex.AdapterKind != supportedQuoteAdapter {
		return normalizedSwapRequest{}, swapDomainError(SwapQuoteUnsupportedAdapter)
	}
	if input.Standard != TokenStandardERC20 || output.Standard != TokenStandardERC20 {
		return normalizedSwapRequest{}, swapDomainError(SwapQuoteUnsupportedStandard)
	}
	if !matchesSupportedQuoteCapability(pool, dex, input, output) {
		return normalizedSwapRequest{}, swapDomainError(SwapQuoteUnsupportedToken)
	}
	return normalizedSwapRequest{
		chainID:                 request.ChainID,
		poolDefinitionID:        request.PoolDefinitionID,
		inputTokenDeploymentID:  request.InputTokenDeploymentID,
		outputTokenDeploymentID: request.OutputTokenDeploymentID,
		amountInText:            request.AmountIn,
		amountIn:                amountIn,
		freshness:               freshness,
		pool:                    pool,
		dex:                     dex,
		input:                   input,
		output:                  output,
	}, nil
}

func normalizeSwapFreshness(value *SwapFreshness) (normalizedFreshness, error) {
	result := normalizedFreshness{maxBlockAgeSeconds: 120, maxBlockLag: 3, maxClockSkewSeconds: 5}
	if value == nil {
		return result, nil
	}
	if value.MaxBlockAgeSeconds != nil {
		if *value.MaxBlockAgeSeconds > 86400 {
			return normalizedFreshness{}, swapDomainError(SwapQuoteInvalidArgument)
		}
		result.maxBlockAgeSeconds = *value.MaxBlockAgeSeconds
	}
	if value.MaxBlockLag != nil {
		if *value.MaxBlockLag > 1024 {
			return normalizedFreshness{}, swapDomainError(SwapQuoteInvalidArgument)
		}
		result.maxBlockLag = *value.MaxBlockLag
	}
	if value.MaxClockSkewSeconds != nil {
		if *value.MaxClockSkewSeconds > 300 {
			return normalizedFreshness{}, swapDomainError(SwapQuoteInvalidArgument)
		}
		result.maxClockSkewSeconds = *value.MaxClockSkewSeconds
	}
	return result, nil
}

func parseSwapAmount(value string) (*big.Int, error) {
	if len(value) > 78 || !uint256DecimalPattern.MatchString(value) {
		return nil, swapDomainError(SwapQuoteInvalidArgument)
	}
	parsed, ok := new(big.Int).SetString(value, 10)
	if !ok || parsed.Sign() <= 0 || parsed.Cmp(uint256Max) > 0 {
		return nil, swapDomainError(SwapQuoteInvalidArgument)
	}
	return parsed, nil
}

func sameUnorderedPair(requestA, requestB, poolA, poolB string) bool {
	left, right := requestA, requestB
	if right < left {
		left, right = right, left
	}
	poolLeft, poolRight := poolA, poolB
	if poolRight < poolLeft {
		poolLeft, poolRight = poolRight, poolLeft
	}
	return left == poolLeft && right == poolRight
}

func normalizeExecutionRequest(request PrepareExactInputSwapRequest, clock func() int64) (normalizedExecutionRequest, error) {
	sender, err := normalizeExecutionAddress(request.Sender)
	if err != nil {
		return normalizedExecutionRequest{}, err
	}
	recipient, err := normalizeExecutionAddress(request.Recipient)
	if err != nil {
		return normalizedExecutionRequest{}, err
	}
	slippageBps, err := normalizeExecutionSlippage(request.SlippageBps)
	if err != nil {
		return normalizedExecutionRequest{}, err
	}
	deadline, deadlineValue, err := parseExecutionDeadline(request.Deadline)
	if err != nil {
		return normalizedExecutionRequest{}, err
	}
	if deadlineValue.Cmp(big.NewInt(clock())) <= 0 {
		return normalizedExecutionRequest{}, executionDomainError(SwapExecutionInvalidArgument)
	}

	// Copy the one nested request value before quote normalization. The
	// normalized quote retains only scalar freshness bounds, so mutations made
	// while RPC is in flight cannot affect validation or freshness policy.
	var freshness *SwapFreshness
	if request.Freshness != nil {
		copyValue := *request.Freshness
		if request.Freshness.MaxBlockAgeSeconds != nil {
			value := *request.Freshness.MaxBlockAgeSeconds
			copyValue.MaxBlockAgeSeconds = &value
		}
		if request.Freshness.MaxBlockLag != nil {
			value := *request.Freshness.MaxBlockLag
			copyValue.MaxBlockLag = &value
		}
		if request.Freshness.MaxClockSkewSeconds != nil {
			value := *request.Freshness.MaxClockSkewSeconds
			copyValue.MaxClockSkewSeconds = &value
		}
		freshness = &copyValue
	}
	quoteRequest := ExactInputQuoteRequest{
		ChainID:                 request.ChainID,
		PoolDefinitionID:        request.PoolDefinitionID,
		InputTokenDeploymentID:  request.InputTokenDeploymentID,
		OutputTokenDeploymentID: request.OutputTokenDeploymentID,
		AmountIn:                request.AmountIn,
		Freshness:               freshness,
	}
	normalized, err := normalizeSwapRequest(quoteRequest)
	if err != nil {
		var quoteErr *SwapQuoteError
		if errors.As(err, &quoteErr) {
			switch quoteErr.Code {
			case SwapQuoteUnknownPool, SwapQuoteUnsupportedAdapter, SwapQuoteUnsupportedToken, SwapQuoteUnsupportedStandard:
				return normalizedExecutionRequest{}, executionDomainError(SwapExecutionUnsupported)
			}
		}
		return normalizedExecutionRequest{}, err
	}
	return normalizedExecutionRequest{
		normalized:    normalized,
		sender:        sender,
		recipient:     recipient,
		slippageBps:   slippageBps,
		deadline:      deadline,
		deadlineValue: deadlineValue,
	}, nil
}

func normalizeExecutionAddress(value string) (string, error) {
	if !evmAddressPattern.MatchString(value) {
		return "", executionDomainError(SwapExecutionInvalidArgument)
	}
	normalized := strings.ToLower(value)
	if normalized == "0x"+strings.Repeat("0", 40) {
		return "", executionDomainError(SwapExecutionInvalidArgument)
	}
	return normalized, nil
}

func normalizeExecutionSlippage(value any) (uint64, error) {
	invalid := func() (uint64, error) {
		return 0, executionDomainError(SwapExecutionInvalidArgument)
	}
	acceptSigned := func(value int64) (uint64, error) {
		if value < 0 || value > 9999 {
			return invalid()
		}
		return uint64(value), nil
	}
	acceptUnsigned := func(value uint64) (uint64, error) {
		if value > 9999 {
			return invalid()
		}
		return value, nil
	}
	switch typed := value.(type) {
	case int:
		return acceptSigned(int64(typed))
	case int8:
		return acceptSigned(int64(typed))
	case int16:
		return acceptSigned(int64(typed))
	case int32:
		return acceptSigned(int64(typed))
	case int64:
		return acceptSigned(typed)
	case uint:
		return acceptUnsigned(uint64(typed))
	case uint8:
		return acceptUnsigned(uint64(typed))
	case uint16:
		return acceptUnsigned(uint64(typed))
	case uint32:
		return acceptUnsigned(uint64(typed))
	case uint64:
		return acceptUnsigned(typed)
	case float32:
		converted := float64(typed)
		if math.IsNaN(converted) || math.IsInf(converted, 0) || math.Trunc(converted) != converted || converted < 0 || converted > 9999 {
			return invalid()
		}
		return uint64(converted), nil
	case float64:
		if math.IsNaN(typed) || math.IsInf(typed, 0) || math.Trunc(typed) != typed || typed < 0 || typed > 9999 {
			return invalid()
		}
		return uint64(typed), nil
	case json.Number:
		parsed, parseErr := typed.Float64()
		if parseErr != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) || math.Trunc(parsed) != parsed || parsed < 0 || parsed > 9999 {
			return invalid()
		}
		return uint64(parsed), nil
	default:
		return invalid()
	}
}

func parseExecutionDeadline(value string) (string, *big.Int, error) {
	if len(value) > 78 || !uint256DecimalPattern.MatchString(value) {
		return "", nil, executionDomainError(SwapExecutionInvalidArgument)
	}
	parsed, ok := new(big.Int).SetString(value, 10)
	if !ok || parsed.Sign() <= 0 || !fitsSwapUint256(parsed) {
		return "", nil, executionDomainError(SwapExecutionInvalidArgument)
	}
	return value, parsed, nil
}
