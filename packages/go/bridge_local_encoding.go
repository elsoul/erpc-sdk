package erpc

// Bytes, hexadecimal, hashes, integers, and ABI words for the local build.

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"strings"

	"golang.org/x/crypto/sha3"
)

func localSHA256Hex(value []byte) string {
	digest := sha256.Sum256(value)
	return hex.EncodeToString(digest[:])
}

func localKeccakHex(value []byte) string {
	hash := sha3.NewLegacyKeccak256()
	_, _ = hash.Write(value)
	return hex.EncodeToString(hash.Sum(nil))
}

func localConcat(parts ...[]byte) []byte {
	total := 0
	for _, part := range parts {
		total += len(part)
	}
	result := make([]byte, 0, total)
	for _, part := range parts {
		result = append(result, part...)
	}
	return result
}

func localHexToBytes(value string) ([]byte, error) {
	source := value
	if strings.HasPrefix(source, "0x") {
		source = source[2:]
	}
	if len(source)%2 != 0 {
		return nil, errors.New("hex")
	}
	result, err := hex.DecodeString(source)
	if err != nil {
		return nil, err
	}
	return result, nil
}

func localWordUint(value uint64) []byte {
	word := make([]byte, 32)
	binary.BigEndian.PutUint64(word[24:], value)
	return word
}

func localWordAddress(value string) ([]byte, error) {
	normalized, err := normalizeEVMAddress(value, BridgeLocalPlanInvalid)
	if err != nil {
		return nil, err
	}
	bytes, err := localHexToBytes(normalized)
	if err != nil || len(bytes) != 20 {
		return nil, errors.New("address")
	}
	return localConcat(make([]byte, 12), bytes), nil
}

func localPad32(value []byte) []byte {
	length := ((len(value) + 31) / 32) * 32
	result := make([]byte, length)
	copy(result, value)
	return result
}

func localEncodeABIBytes(value []byte) []byte {
	return localConcat(localWordUint(uint64(len(value))), localPad32(value))
}

func localEncodeABIWithDynamics(head, dynamics [][]byte) []byte {
	offset := uint64((len(head) + len(dynamics)) * 32)
	result := make([]byte, 0)
	for _, word := range head {
		result = append(result, word...)
	}
	for _, value := range dynamics {
		result = append(result, localWordUint(offset)...)
		offset += uint64(32 + len(localPad32(value)))
	}
	for _, value := range dynamics {
		result = append(result, localEncodeABIBytes(value)...)
	}
	return result
}

func localWriteUint16BE(value uint16) []byte {
	result := make([]byte, 2)
	binary.BigEndian.PutUint16(result, value)
	return result
}

func localWriteUint16LE(value uint16) []byte {
	result := make([]byte, 2)
	binary.LittleEndian.PutUint16(result, value)
	return result
}

func localWriteUint64BE(value uint64) []byte {
	result := make([]byte, 8)
	binary.BigEndian.PutUint64(result, value)
	return result
}

func localWriteUint64LE(value uint64) []byte {
	result := make([]byte, 8)
	binary.LittleEndian.PutUint64(result, value)
	return result
}

// localBase64Decode decodes at most maximum bytes. An empty value has none.
func localBase64Decode(value string, maximum int) ([]byte, error) {
	if value == "" {
		return []byte{}, nil
	}
	if len(value) > maximum*2 {
		return nil, errors.New("base64")
	}
	decoded, ok := bridgeBase64Decode(value)
	if !ok || len(decoded) > maximum {
		return nil, errors.New("base64")
	}
	return decoded, nil
}

// localCanonicalHexBytes decodes at least one byte, written after 0x.
func localCanonicalHexBytes(value string) ([]byte, error) {
	if !strings.HasPrefix(value, "0x") {
		return nil, errors.New("hex")
	}
	bytes, err := localHexToBytes(value)
	if err != nil || len(bytes) == 0 {
		return nil, errors.New("hex")
	}
	return bytes, nil
}

func mustLocalHexBytes(value string) []byte {
	bytes, _ := localHexToBytes(value)
	return bytes
}
