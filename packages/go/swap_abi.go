package erpc

// Block headers, quantities, and ABI words that the swap client reads and writes.

import (
	"context"
	"encoding/json"
	"math/big"
	"strings"
)

func (s *SwapClient) rpcRaw(ctx context.Context, transport *httpRPCTransport, method string, params []any) (json.RawMessage, error) {
	var result json.RawMessage
	if err := transport.request(ctx, method, params, &result); err != nil {
		return nil, err
	}
	return result, nil
}

func fitsSwapUint256(value *big.Int) bool {
	return value != nil && value.Sign() >= 0 && value.Cmp(uint256Max) <= 0
}

func assertSwapChainID(raw json.RawMessage, chainID string) error {
	network, err := parseSwapHexQuantity(raw, SwapQuoteChainMismatch)
	if err != nil {
		return err
	}
	var expected uint64
	ids := DexChainIDs()
	switch chainID {
	case ids["ethereum"]:
		expected = 1
	case ids["avalancheC"]:
		expected = 43114
	default:
		return swapDomainError(SwapQuoteChainMismatch)
	}
	if network.Cmp(new(big.Int).SetUint64(expected)) != 0 {
		return swapDomainError(SwapQuoteChainMismatch)
	}
	return nil
}

func parseSwapHeader(raw json.RawMessage) (swapHeader, error) {
	var object map[string]json.RawMessage
	if err := json.Unmarshal(raw, &object); err != nil || object == nil {
		return swapHeader{}, swapDomainError(SwapQuoteStateStale)
	}
	number, err := parseSwapHexQuantity(object["number"], SwapQuoteStateStale)
	if err != nil {
		return swapHeader{}, err
	}
	hash, err := parseSwapHexBytes(object["hash"], 32, SwapQuoteStateStale)
	if err != nil {
		return swapHeader{}, err
	}
	timestamp, err := parseSwapHexQuantity(object["timestamp"], SwapQuoteStateStale)
	if err != nil {
		return swapHeader{}, err
	}
	return swapHeader{number: number, hash: hash, timestamp: timestamp}, nil
}

func rawString(raw json.RawMessage) (string, bool) {
	var value string
	if len(raw) == 0 || json.Unmarshal(raw, &value) != nil {
		return "", false
	}
	return value, true
}

func parseSwapHexBytes(raw json.RawMessage, expectedBytes int, code SwapQuoteErrorCode) (string, error) {
	value, ok := rawString(raw)
	if !ok || !hexBytesPattern.MatchString(value) || (len(value)-2)%2 != 0 {
		return "", swapDomainError(code)
	}
	if expectedBytes > 0 && len(value) != expectedBytes*2+2 {
		return "", swapDomainError(code)
	}
	return strings.ToLower(value), nil
}

func parseSwapHexQuantity(raw json.RawMessage, code SwapQuoteErrorCode) (*big.Int, error) {
	value, ok := rawString(raw)
	if !ok || len(value) > 66 || !hexQuantityPattern.MatchString(value) {
		return nil, swapDomainError(code)
	}
	parsed, ok := new(big.Int).SetString(value[2:], 16)
	if !ok || !fitsSwapUint256(parsed) {
		return nil, swapDomainError(code)
	}
	return parsed, nil
}

func parseSwapDecimalQuantity(value *string, code SwapQuoteErrorCode) (*big.Int, error) {
	if value == nil || len(*value) > 78 || !nonNegativeDecimalPattern.MatchString(*value) {
		return nil, swapDomainError(code)
	}
	parsed, ok := new(big.Int).SetString(*value, 10)
	if !ok || !fitsSwapUint256(parsed) {
		return nil, swapDomainError(code)
	}
	return parsed, nil
}

func parseSwapAddressWord(raw json.RawMessage) (string, error) {
	value, err := parseSwapHexBytes(raw, 32, SwapQuoteInvalidPoolState)
	if err != nil {
		return "", err
	}
	word := value[2:]
	if !strings.HasPrefix(word, strings.Repeat("0", 24)) || !evmAddressPattern.MatchString("0x"+word[24:]) {
		return "", swapDomainError(SwapQuoteInvalidPoolState)
	}
	return "0x" + word[24:], nil
}

func parseSwapReserves(raw json.RawMessage) (swapReserves, error) {
	value, err := parseSwapHexBytes(raw, 96, SwapQuoteInvalidPoolState)
	if err != nil {
		return swapReserves{}, err
	}
	payload := value[2:]
	reserve0, err := parseSwapWord(payload[:64], uint112Max)
	if err != nil {
		return swapReserves{}, err
	}
	reserve1, err := parseSwapWord(payload[64:128], uint112Max)
	if err != nil {
		return swapReserves{}, err
	}
	if _, err := parseSwapWord(payload[128:192], uint32Max); err != nil {
		return swapReserves{}, err
	}
	return swapReserves{reserve0: reserve0, reserve1: reserve1}, nil
}

func parseSwapWord(payload string, maximum *big.Int) (*big.Int, error) {
	parsed, ok := new(big.Int).SetString(payload, 16)
	if !ok || parsed.Cmp(maximum) > 0 {
		return nil, swapDomainError(SwapQuoteInvalidPoolState)
	}
	return parsed, nil
}

func encodeSwapAddressArgument(address string) (string, bool) {
	if !evmAddressPattern.MatchString(address) {
		return "", false
	}
	return strings.Repeat("0", 24) + strings.ToLower(address[2:]), true
}

func parseExecutionHexBytes(raw json.RawMessage, expectedBytes int, code SwapExecutionErrorCode) (string, error) {
	value, ok := rawString(raw)
	if !ok || !hexBytesPattern.MatchString(value) || (len(value)-2)%2 != 0 || (expectedBytes > 0 && len(value) != expectedBytes*2+2) {
		return "", executionDomainError(code)
	}
	return strings.ToLower(value), nil
}

func parseExecutionAddressWord(raw json.RawMessage, code SwapExecutionErrorCode) (string, error) {
	value, err := parseExecutionHexBytes(raw, 32, code)
	if err != nil {
		return "", err
	}
	word := value[2:]
	if !strings.HasPrefix(word, strings.Repeat("0", 24)) || !evmAddressPattern.MatchString("0x"+word[24:]) {
		return "", executionDomainError(code)
	}
	return "0x" + word[24:], nil
}

func parseExecutionUintWord(raw json.RawMessage, code SwapExecutionErrorCode) (*big.Int, error) {
	value, err := parseExecutionHexBytes(raw, 32, code)
	if err != nil {
		return nil, err
	}
	parsed, ok := new(big.Int).SetString(value[2:], 16)
	if !ok || !fitsSwapUint256(parsed) {
		return nil, executionDomainError(code)
	}
	return parsed, nil
}

func parseExecutionUintArrayOfTwo(raw json.RawMessage) ([2]*big.Int, error) {
	value, err := parseExecutionHexBytes(raw, 0, SwapExecutionInvalidSimulation)
	if err != nil {
		return [2]*big.Int{}, err
	}
	payload := value[2:]
	if len(payload) != 256 {
		return [2]*big.Int{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	offset, ok := new(big.Int).SetString(payload[:64], 16)
	if !ok || offset.Cmp(big.NewInt(0x20)) != 0 {
		return [2]*big.Int{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	length, ok := new(big.Int).SetString(payload[64:128], 16)
	if !ok || length.Cmp(big.NewInt(2)) != 0 {
		return [2]*big.Int{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	first, ok := new(big.Int).SetString(payload[128:192], 16)
	if !ok || !fitsSwapUint256(first) {
		return [2]*big.Int{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	second, ok := new(big.Int).SetString(payload[192:256], 16)
	if !ok || !fitsSwapUint256(second) {
		return [2]*big.Int{}, executionDomainError(SwapExecutionInvalidSimulation)
	}
	return [2]*big.Int{first, second}, nil
}
