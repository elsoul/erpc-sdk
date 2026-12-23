package erpc

// Bytes, hexadecimal, hashes, integers, and ABI words for the local build.

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"math/big"
	"strings"

	"golang.org/x/crypto/sha3"
)

func localBytesToHex(value []byte) string { return hex.EncodeToString(value) }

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

func localWordBigUint(value *big.Int) ([]byte, error) {
	if value == nil || value.Sign() < 0 || value.BitLen() > 256 {
		return nil, errors.New("uint256")
	}
	word := make([]byte, 32)
	value.FillBytes(word)
	return word, nil
}

func localWordAddress(value string) ([]byte, error) {
	normalized, err := localNormalizeEVMAddress(value)
	if err != nil {
		return nil, err
	}
	bytes, err := localHexToBytes(normalized)
	if err != nil || len(bytes) != 20 {
		return nil, errors.New("address")
	}
	return localConcat(make([]byte, 12), bytes), nil
}

func localWordBytes32(value []byte) ([]byte, error) {
	if len(value) != 32 {
		return nil, errors.New("bytes32")
	}
	return append([]byte(nil), value...), nil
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

func localBase64Decode(value string, maximum int, allowEmpty bool) ([]byte, error) {
	if value == "" && allowEmpty {
		return []byte{}, nil
	}
	if value == "" || len(value) > maximum*2 || len(value)%4 != 0 {
		return nil, errors.New("base64")
	}
	decoded, err := base64.StdEncoding.DecodeString(value)
	if err != nil || len(decoded) > maximum || base64.StdEncoding.EncodeToString(decoded) != value {
		return nil, errors.New("base64")
	}
	return decoded, nil
}

func localCanonicalHexBytes(value string, allowEmpty bool) ([]byte, error) {
	if !strings.HasPrefix(value, "0x") {
		return nil, errors.New("hex")
	}
	bytes, err := localHexToBytes(value)
	if err != nil || (!allowEmpty && len(bytes) == 0) {
		return nil, errors.New("hex")
	}
	for _, character := range value[2:] {
		if !bridgeIsHexDigit(byte(character)) {
			return nil, errors.New("hex")
		}
	}
	return bytes, nil
}

func mustLocalHexBytes(value string) []byte {
	bytes, _ := localHexToBytes(value)
	return bytes
}
