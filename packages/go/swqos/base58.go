package swqos

const base58Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"

// base58Encode encodes bytes in the Bitcoin base58 alphabet Solana uses for
// public keys and signatures.
func base58Encode(input []byte) string {
	zeros := 0
	for zeros < len(input) && input[zeros] == 0 {
		zeros++
	}
	// digits holds the base-58 digits, least significant first.
	digits := make([]byte, 0, len(input)*138/100+1)
	for _, value := range input[zeros:] {
		carry := int(value)
		for index := range digits {
			carry += int(digits[index]) << 8
			digits[index] = byte(carry % 58)
			carry /= 58
		}
		for carry > 0 {
			digits = append(digits, byte(carry%58))
			carry /= 58
		}
	}
	out := make([]byte, 0, zeros+len(digits))
	for range zeros {
		out = append(out, base58Alphabet[0])
	}
	for index := len(digits) - 1; index >= 0; index-- {
		out = append(out, base58Alphabet[digits[index]])
	}
	return string(out)
}
