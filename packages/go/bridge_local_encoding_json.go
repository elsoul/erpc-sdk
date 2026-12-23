package erpc

// Stable JSON for hashing, and typed reads of provider JSON.

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
)

func localStableJSON(value any) ([]byte, error) {
	switch typed := value.(type) {
	case nil:
		return []byte("null"), nil
	case string:
		return json.Marshal(typed)
	case bool:
		if typed {
			return []byte("true"), nil
		}
		return []byte("false"), nil
	case json.Number:
		if typed.String() == "" {
			return nil, errors.New("number")
		}
		parsed, err := strconv.ParseFloat(typed.String(), 64)
		if err != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) {
			return nil, errors.New("number")
		}
		return []byte(typed.String()), nil
	case int:
		return []byte(strconv.FormatInt(int64(typed), 10)), nil
	case int8:
		return []byte(strconv.FormatInt(int64(typed), 10)), nil
	case int16:
		return []byte(strconv.FormatInt(int64(typed), 10)), nil
	case int32:
		return []byte(strconv.FormatInt(int64(typed), 10)), nil
	case int64:
		return []byte(strconv.FormatInt(typed, 10)), nil
	case uint:
		return []byte(strconv.FormatUint(uint64(typed), 10)), nil
	case uint8:
		return []byte(strconv.FormatUint(uint64(typed), 10)), nil
	case uint16:
		return []byte(strconv.FormatUint(uint64(typed), 10)), nil
	case uint32:
		return []byte(strconv.FormatUint(uint64(typed), 10)), nil
	case uint64:
		return []byte(strconv.FormatUint(typed, 10)), nil
	case []byte:
		return nil, errors.New("bytes")
	case []any:
		parts := make([][]byte, len(typed))
		for index, child := range typed {
			encoded, err := localStableJSON(child)
			if err != nil {
				return nil, err
			}
			parts[index] = encoded
		}
		return localConcat([]byte{'['}, bytesJoin(parts), []byte{']'}), nil
	case []string:
		parts := make([][]byte, len(typed))
		for index, child := range typed {
			encoded, err := localStableJSON(child)
			if err != nil {
				return nil, err
			}
			parts[index] = encoded
		}
		return localConcat([]byte{'['}, bytesJoin(parts), []byte{']'}), nil
	case map[string]any:
		keys := make([]string, 0, len(typed))
		for key := range typed {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		parts := make([][]byte, 0, len(keys))
		for _, key := range keys {
			encodedKey, err := json.Marshal(key)
			if err != nil {
				return nil, err
			}
			encodedValue, err := localStableJSON(typed[key])
			if err != nil {
				return nil, err
			}
			parts = append(parts, localConcat(encodedKey, []byte{':'}, encodedValue))
		}
		return localConcat([]byte{'{'}, bytesJoin(parts), []byte{'}'}), nil
	default:
		return nil, fmt.Errorf("unsupported stable JSON type %T", value)
	}
}

func bytesJoin(parts [][]byte) []byte {
	if len(parts) == 0 {
		return nil
	}
	total := 0
	for _, part := range parts {
		total += len(part)
	}
	result := make([]byte, 0, total+len(parts)-1)
	for index, part := range parts {
		if index > 0 {
			result = append(result, ',')
		}
		result = append(result, part...)
	}
	return result
}

func localStableHash(value any) (string, error) {
	encoded, err := localStableJSON(value)
	if err != nil {
		return "", err
	}
	return localSHA256Hex(encoded), nil
}

func localStrictClone[T any](value T) (T, error) {
	encoded, err := json.Marshal(value)
	if err != nil {
		var zero T
		return zero, err
	}
	var clone T
	if err := json.Unmarshal(encoded, &clone); err != nil {
		var zero T
		return zero, err
	}
	return clone, nil
}

func localRawNumberZero(value any) bool {
	switch typed := value.(type) {
	case json.Number:
		parsed, err := strconv.ParseFloat(typed.String(), 64)
		return err == nil && !math.IsNaN(parsed) && !math.IsInf(parsed, 0) && parsed == 0
	case string:
		return typed == "0"
	default:
		return false
	}
}

func localObjectValue(node *bridgeJSONNode, key string) (any, bool) {
	return bridgeObjectValue(node, key)
}

func localRequiredNode(node *bridgeJSONNode, key string) (*bridgeJSONNode, error) {
	child, ok := bridgeObjectNode(node, key)
	if !ok {
		return nil, errors.New("required")
	}
	return child, nil
}

func localExactObjectKeys(node *bridgeJSONNode, expected ...string) bool {
	if node == nil || node.objectEntries == nil || len(node.objectEntries) != len(expected) {
		return false
	}
	allowed := make(map[string]struct{}, len(expected))
	for _, key := range expected {
		allowed[key] = struct{}{}
	}
	for key := range node.objectEntries {
		if _, ok := allowed[key]; !ok {
			return false
		}
	}
	return true
}

func localString(node *bridgeJSONNode, key string, allowEmpty bool) (string, error) {
	return bridgeProviderString(node, key, allowEmpty)
}

func localBool(node *bridgeJSONNode, key string) (bool, error) {
	return bridgeProviderBool(node, key)
}

func localInteger(node *bridgeJSONNode, key string) (int64, error) {
	return bridgeProviderInteger(node, key)
}

func localRawUint64(node *bridgeJSONNode, key string, required bool) (uint64, error) {
	value, present := localObjectValue(node, key)
	if !present && !required {
		return 0, nil
	}
	text, ok := value.(string)
	if !ok {
		return 0, errors.New("uint64")
	}
	_, parsed, err := localUint64String(text, false)
	return parsed, err
}

func localRawNumberLexeme(node *bridgeJSONNode, key string, required bool) (string, error) {
	child, present := bridgeObjectNode(node, key)
	if !present {
		if required {
			return "", errors.New("number")
		}
		return "", nil
	}
	if child == nil || child.rawNumber == "" {
		return "", errors.New("number")
	}
	return child.rawNumber, nil
}

func localArrayNode(node *bridgeJSONNode, index int) (*bridgeJSONNode, error) {
	if node == nil || node.arrayItems == nil || index < 0 || index >= len(node.arrayItems) {
		return nil, errors.New("array")
	}
	return node.arrayItems[index], nil
}

func localSafeRawInteger(value any, minimum, maximum int64) error {
	number, ok := value.(json.Number)
	if !ok {
		return errors.New("integer")
	}
	parsed, err := strconv.ParseInt(number.String(), 10, 64)
	if err != nil || parsed < minimum || parsed > maximum || strings.ContainsAny(number.String(), ".eE") {
		return errors.New("integer")
	}
	return nil
}
