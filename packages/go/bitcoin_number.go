package erpc

// Bitcoin JSON numbers, compared and converted without a loss of precision.

import (
	"strconv"
	"strings"
)

// bitcoinJSONNumberTuple is the canonical mathematical representation used by
// the exact Bitcoin response decoder. The wire spelling is retained by
// json.Number; this tuple is only used internally when a numeric value has to
// be compared with another numeric value such as a JSON-RPC id.
type bitcoinJSONNumberTuple struct {
	Sign        int
	Coefficient string
	Exponent10  string
}

var bitcoinUnsignedIntegerToken = func(value string) bool {
	if value == "0" {
		return true
	}
	if value == "" || value[0] < '1' || value[0] > '9' {
		return false
	}
	for index := 1; index < len(value); index++ {
		if value[index] < '0' || value[index] > '9' {
			return false
		}
	}
	return true
}

func bitcoinSignedIntegerToken(value string) bool {
	if value == "" {
		return false
	}
	if value[0] == '-' {
		return bitcoinUnsignedIntegerToken(value[1:])
	}
	if value[0] == '+' {
		return bitcoinUnsignedIntegerToken(value[1:])
	}
	return bitcoinUnsignedIntegerToken(value)
}

// canonicalizeBitcoinNumber validates a JSON number without converting it to
// a binary floating-point value.
func canonicalizeBitcoinNumber(value string) (bitcoinJSONNumberTuple, bool) {
	if len(value) == 0 || len(value) > bitcoinMaxLexemeBytes {
		return bitcoinJSONNumberTuple{}, false
	}
	index := 0
	sign := 1
	if value[index] == '-' {
		sign = -1
		index++
		if index == len(value) {
			return bitcoinJSONNumberTuple{}, false
		}
	}

	integerStart := index
	if value[index] == '0' {
		index++
		if index < len(value) && value[index] >= '0' && value[index] <= '9' {
			return bitcoinJSONNumberTuple{}, false
		}
	} else if value[index] >= '1' && value[index] <= '9' {
		index++
		for index < len(value) && value[index] >= '0' && value[index] <= '9' {
			index++
		}
	} else {
		return bitcoinJSONNumberTuple{}, false
	}
	integer := value[integerStart:index]
	fraction := ""
	if index < len(value) && value[index] == '.' {
		index++
		fractionStart := index
		for index < len(value) && value[index] >= '0' && value[index] <= '9' {
			index++
		}
		if fractionStart == index {
			return bitcoinJSONNumberTuple{}, false
		}
		fraction = value[fractionStart:index]
	}

	exponent := 0
	if index < len(value) && (value[index] == 'e' || value[index] == 'E') {
		index++
		exponentSign := 1
		if index < len(value) && (value[index] == '-' || value[index] == '+') {
			if value[index] == '-' {
				exponentSign = -1
			}
			index++
		}
		exponentStart := index
		exponentValue := 0
		significantDigits := 0
		seenNonZero := false
		for index < len(value) && value[index] >= '0' && value[index] <= '9' {
			digit := int(value[index] - '0')
			if digit != 0 || seenNonZero {
				seenNonZero = true
				significantDigits++
				// A five-digit bound is enough for the approved +/-10,000 domain
				// after insignificant leading zeroes have been discarded.
				if significantDigits > 5 {
					return bitcoinJSONNumberTuple{}, false
				}
				exponentValue = exponentValue*10 + digit
			}
			if exponentValue > bitcoinMaxExponent10 {
				return bitcoinJSONNumberTuple{}, false
			}
			index++
		}
		if exponentStart == index {
			return bitcoinJSONNumberTuple{}, false
		}
		exponent = exponentSign * exponentValue
	}
	if index != len(value) {
		return bitcoinJSONNumberTuple{}, false
	}
	if len(integer)+len(fraction) > bitcoinMaxCoefficientDigits {
		return bitcoinJSONNumberTuple{}, false
	}

	coefficient := strings.TrimLeft(integer+fraction, "0")
	if coefficient == "" {
		return bitcoinJSONNumberTuple{Sign: 0, Coefficient: "0", Exponent10: "0"}, true
	}
	trimmed := strings.TrimRight(coefficient, "0")
	trailingZeroes := len(coefficient) - len(trimmed)
	exponent10 := exponent - len(fraction) + trailingZeroes
	if exponent10 < bitcoinMinExponent10 || exponent10 > bitcoinMaxExponent10 {
		return bitcoinJSONNumberTuple{}, false
	}
	return bitcoinJSONNumberTuple{
		Sign:        sign,
		Coefficient: trimmed,
		Exponent10:  strconv.Itoa(exponent10),
	}, true
}

func bitcoinNumberTuplesEqual(left, right bitcoinJSONNumberTuple) bool {
	return left.Sign == right.Sign && left.Coefficient == right.Coefficient && left.Exponent10 == right.Exponent10
}
