package erpc

// Hashes of JSON values, and typed reads of provider JSON.

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"
)

// localStableHash hashes a value as JSON. The keys of a map are in order, so
// the hash is the same in every SDK.
func localStableHash(value any) (string, error) {
	encoded, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return localSHA256Hex(encoded), nil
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

func localRawUint64(node *bridgeJSONNode, key string) (uint64, error) {
	value, _ := bridgeObjectValue(node, key)
	text, ok := value.(string)
	if !ok {
		return 0, errors.New("uint64")
	}
	return parseCanonicalUint64(text, BridgeLocalPlanInvalid)
}

func localRawNumberLexeme(node *bridgeJSONNode, key string) (string, error) {
	child, present := bridgeObjectNode(node, key)
	if !present || child == nil || child.rawNumber == "" {
		return "", errors.New("number")
	}
	return child.rawNumber, nil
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
