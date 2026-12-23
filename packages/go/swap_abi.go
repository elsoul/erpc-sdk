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

// blockHeader reads the header of a block: "latest", or a number.
func (s *SwapClient) blockHeader(ctx context.Context, transport *httpRPCTransport, block string) (swapHeader, error) {
	raw, err := s.rpcRaw(ctx, transport, "eth_getBlockByNumber", []any{block, false})
	if err != nil {
		return swapHeader{}, err
	}
	return parseSwapHeader(raw)
}

// callContract calls a contract at the block of the selector.
func (s *SwapClient) callContract(ctx context.Context, transport *httpRPCTransport, address, data string, selector map[string]any) (json.RawMessage, error) {
	return s.rpcRaw(ctx, transport, "eth_call", []any{map[string]string{"to": address, "data": data}, selector})
}

// selector names the block of a header, for reads of its state.
func (header swapHeader) selector() map[string]any {
	return map[string]any{"blockHash": header.hash, "requireCanonical": true}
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
	hash, err := parseSwapHexBytes(object["hash"], 32, swapDomainError(SwapQuoteStateStale))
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

// parseSwapHexBytes reads hexadecimal bytes in lower case. It takes any number
// of them when expectedBytes is 0.
func parseSwapHexBytes(raw json.RawMessage, expectedBytes int, invalid error) (string, error) {
	value, ok := rawString(raw)
	if !ok || !hexBytesPattern.MatchString(value) || len(value)%2 != 0 || (expectedBytes > 0 && len(value) != expectedBytes*2+2) {
		return "", invalid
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

func parseSwapAddressWord(raw json.RawMessage, invalid error) (string, error) {
	value, err := parseSwapHexBytes(raw, 32, invalid)
	if err != nil {
		return "", err
	}
	word := value[2:]
	if !strings.HasPrefix(word, strings.Repeat("0", 24)) {
		return "", invalid
	}
	return "0x" + word[24:], nil
}

// parseSwapWords reads one number for each maximum, and refuses a larger one.
func parseSwapWords(raw json.RawMessage, invalid error, maximums ...*big.Int) ([]*big.Int, error) {
	value, err := parseSwapHexBytes(raw, 32*len(maximums), invalid)
	if err != nil {
		return nil, err
	}
	words := make([]*big.Int, len(maximums))
	for index, maximum := range maximums {
		parsed, ok := new(big.Int).SetString(value[2+64*index:66+64*index], 16)
		if !ok || parsed.Cmp(maximum) > 0 {
			return nil, invalid
		}
		words[index] = parsed
	}
	return words, nil
}

func parseSwapReserves(raw json.RawMessage) (swapReserves, error) {
	words, err := parseSwapWords(raw, swapDomainError(SwapQuoteInvalidPoolState), uint112Max, uint112Max, uint32Max)
	if err != nil {
		return swapReserves{}, err
	}
	return swapReserves{reserve0: words[0], reserve1: words[1]}, nil
}

// parseSwapAmounts reads the two amounts that a router answers with.
func parseSwapAmounts(raw json.RawMessage) ([2]*big.Int, error) {
	invalid := executionDomainError(SwapExecutionInvalidSimulation)
	words, err := parseSwapWords(raw, invalid, uint256Max, uint256Max, uint256Max, uint256Max)
	if err != nil {
		return [2]*big.Int{}, err
	}
	if words[0].Cmp(big.NewInt(0x20)) != 0 || words[1].Cmp(big.NewInt(2)) != 0 {
		return [2]*big.Int{}, invalid
	}
	return [2]*big.Int{words[2], words[3]}, nil
}

func encodeSwapAddressArgument(address string) (string, bool) {
	if !isValidEVMAddress(address) {
		return "", false
	}
	return strings.Repeat("0", 24) + strings.ToLower(address[2:]), true
}
