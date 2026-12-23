package erpc

// Base58, base64, and the wire format of an unsigned Solana transaction.

import (
	"encoding/base64"
	"reflect"
	"strings"
)

func bridgeBase58Encode(bytes []byte) string {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
	zeroes := 0
	for zeroes < len(bytes) && bytes[zeroes] == 0 {
		zeroes++
	}
	if zeroes == len(bytes) {
		return strings.Repeat("1", zeroes)
	}
	digits := []byte{0}
	for _, value := range bytes {
		carry := int(value)
		for i := range digits {
			current := int(digits[i])*256 + carry
			digits[i] = byte(current % 58)
			carry = current / 58
		}
		for carry > 0 {
			digits = append(digits, byte(carry%58))
			carry /= 58
		}
	}
	var result strings.Builder
	result.WriteString(strings.Repeat("1", zeroes))
	for i := len(digits) - 1; i >= 0; i-- {
		result.WriteByte(alphabet[digits[i]])
	}
	return result.String()
}

func bridgeBase58Decode(value string, expectedBytes int) ([]byte, bool) {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
	if value == "" || len(value) > expectedBytes*2 {
		return nil, false
	}
	digits := []byte{0}
	for _, character := range value {
		position := strings.IndexRune(alphabet, character)
		if position < 0 {
			return nil, false
		}
		carry := position
		for i := range digits {
			current := int(digits[i])*58 + carry
			digits[i] = byte(current % 256)
			carry = current / 256
		}
		for carry > 0 {
			digits = append(digits, byte(carry%256))
			carry /= 256
		}
	}
	zeroes := 0
	for zeroes < len(value) && value[zeroes] == '1' {
		zeroes++
	}
	allZeroDigits := len(digits) == 1 && digits[0] == 0
	length := zeroes
	if !allZeroDigits {
		length += len(digits)
	}
	result := make([]byte, length)
	if !allZeroDigits {
		for i := range digits {
			result[len(result)-1-i] = digits[i]
		}
	}
	if len(result) != expectedBytes || bridgeBase58Encode(result) != value {
		return nil, false
	}
	return result, true
}

func bridgeBase64Decode(value string) ([]byte, bool) {
	if value == "" {
		return nil, false
	}
	decoded, err := base64.StdEncoding.DecodeString(value)
	if err != nil || base64.StdEncoding.EncodeToString(decoded) != value {
		return nil, false
	}
	return decoded, true
}

func readBridgeShortVec(bytes []byte, index *int, maximum int) (int, bool) {
	value := 0
	shift := 0
	for count := 0; count < 5; count++ {
		if *index >= len(bytes) {
			return 0, false
		}
		byteValue := bytes[*index]
		*index++
		payload := int(byteValue & 0x7f)
		if shift >= 28 || payload > int(^uint(0)>>1)>>shift {
			return 0, false
		}
		value += payload << shift
		if byteValue&0x80 == 0 {
			if count > 0 && payload == 0 || value > maximum {
				return 0, false
			}
			return value, true
		}
		shift += 7
	}
	return 0, false
}

func bridgeReadBytes(bytes []byte, index *int, count int) ([]byte, bool) {
	if count < 0 || *index < 0 || *index+count > len(bytes) {
		return nil, false
	}
	value := bytes[*index : *index+count]
	*index += count
	return value, true
}

func bridgeAllZero(bytes []byte) bool {
	for _, value := range bytes {
		if value != 0 {
			return false
		}
	}
	return true
}

func validateSolanaWireTransaction(encoded, feePayer string) error {
	bytes, ok := bridgeBase64Decode(encoded)
	if !ok || len(bytes) == 0 || len(bytes) > bridgeMaxSolanaWireBytes {
		return bridgeError(BridgeBuildInvalid)
	}
	index := 0
	signatureCount, ok := readBridgeShortVec(bytes, &index, 1)
	if !ok || signatureCount != 1 {
		return bridgeError(BridgeBuildInvalid)
	}
	signature, ok := bridgeReadBytes(bytes, &index, 64)
	if !ok || !bridgeAllZero(signature) {
		return bridgeError(BridgeBuildInvalid)
	}
	version, ok := bridgeReadBytes(bytes, &index, 1)
	if !ok || version[0] != 0x80 {
		return bridgeError(BridgeBuildInvalid)
	}
	header, ok := bridgeReadBytes(bytes, &index, 3)
	if !ok || header[0] != 1 || header[1] != 0 {
		return bridgeError(BridgeBuildInvalid)
	}
	staticCount, ok := readBridgeShortVec(bytes, &index, 64)
	if !ok || staticCount == 0 || int(header[2]) >= staticCount {
		return bridgeError(BridgeBuildInvalid)
	}
	staticKeys, ok := bridgeReadBytes(bytes, &index, staticCount*32)
	if !ok {
		return bridgeError(BridgeBuildInvalid)
	}
	payer, payerOK := bridgeBase58Decode(feePayer, 32)
	if !payerOK || !reflect.DeepEqual(staticKeys[:32], payer) {
		return bridgeError(BridgeBuildInvalid)
	}
	if _, ok = bridgeReadBytes(bytes, &index, 32); !ok {
		return bridgeError(BridgeBuildInvalid)
	}
	instructionCount, ok := readBridgeShortVec(bytes, &index, 64)
	if !ok {
		return bridgeError(BridgeBuildInvalid)
	}
	largestAccount := -1
	for i := 0; i < instructionCount; i++ {
		program, ok := bridgeReadBytes(bytes, &index, 1)
		if !ok {
			return bridgeError(BridgeBuildInvalid)
		}
		if int(program[0]) > largestAccount {
			largestAccount = int(program[0])
		}
		accountCount, countOK := readBridgeShortVec(bytes, &index, 64)
		if !countOK {
			return bridgeError(BridgeBuildInvalid)
		}
		accounts, accountsOK := bridgeReadBytes(bytes, &index, accountCount)
		if !accountsOK {
			return bridgeError(BridgeBuildInvalid)
		}
		for _, account := range accounts {
			if int(account) > largestAccount {
				largestAccount = int(account)
			}
		}
		dataCount, dataOK := readBridgeShortVec(bytes, &index, 1024)
		if !dataOK {
			return bridgeError(BridgeBuildInvalid)
		}
		if _, dataOK = bridgeReadBytes(bytes, &index, dataCount); !dataOK {
			return bridgeError(BridgeBuildInvalid)
		}
	}
	lookupCount, ok := readBridgeShortVec(bytes, &index, 32)
	if !ok {
		return bridgeError(BridgeBuildInvalid)
	}
	loaded := 0
	for i := 0; i < lookupCount; i++ {
		if _, ok = bridgeReadBytes(bytes, &index, 32); !ok {
			return bridgeError(BridgeBuildInvalid)
		}
		writable, writableOK := readBridgeShortVec(bytes, &index, 64)
		if !writableOK {
			return bridgeError(BridgeBuildInvalid)
		}
		if _, writableOK = bridgeReadBytes(bytes, &index, writable); !writableOK {
			return bridgeError(BridgeBuildInvalid)
		}
		readonly, readonlyOK := readBridgeShortVec(bytes, &index, 64)
		if !readonlyOK {
			return bridgeError(BridgeBuildInvalid)
		}
		if _, readonlyOK = bridgeReadBytes(bytes, &index, readonly); !readonlyOK {
			return bridgeError(BridgeBuildInvalid)
		}
		loaded += writable + readonly
		if loaded > 256 {
			return bridgeError(BridgeBuildInvalid)
		}
	}
	if largestAccount >= staticCount+loaded || index != len(bytes) {
		return bridgeError(BridgeBuildInvalid)
	}
	return nil
}
