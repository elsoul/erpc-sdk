package erpc

// EVM and Solana addresses, and the program addresses derived from them.

import (
	"crypto/sha256"
	"errors"
	"strconv"

	"filippo.io/edwards25519"
)

func localNormalizeEVMAddress(value string) (string, error) {
	return normalizeEVMAddress(value, BridgeLocalPlanInvalid)
}

func localCanonicalSolanaAddress(value string) (string, []byte, error) {
	bytes, ok := bridgeBase58Decode(value, 32)
	if !ok || bridgeBase58Encode(bytes) != value {
		return "", nil, localError(BridgeLocalPlanInvalid)
	}
	return value, bytes, nil
}

func localUint64String(value string, positive bool) (string, uint64, error) {
	if positive {
		normalized, err := normalizePositiveUint64(value, BridgeLocalPlanInvalid)
		if err != nil {
			return "", 0, err
		}
		parsed, parseErr := strconv.ParseUint(normalized, 10, 64)
		if parseErr != nil {
			return "", 0, localError(BridgeLocalPlanInvalid)
		}
		return normalized, parsed, nil
	}
	return normalizeCanonicalUint64(value, BridgeLocalPlanInvalid)
}

func localNativeAddressBytes(value, chain string) ([]byte, error) {
	if chain == bridgeEthereumChainID {
		return localWordAddress(value)
	}
	_, bytes, err := localCanonicalSolanaAddress(value)
	return bytes, err
}

func localIsOnCurveZIP215(value []byte) bool {
	if len(value) != 32 {
		return false
	}
	_, err := new(edwards25519.Point).SetBytes(value)
	return err == nil
}

func localFindProgramAddress(seeds [][]byte, programID string) (string, uint8, error) {
	if len(seeds) > 16 {
		return "", 0, errors.New("pda")
	}
	for _, seed := range seeds {
		if len(seed) > 32 {
			return "", 0, errors.New("pda")
		}
	}
	program, ok := bridgeBase58Decode(programID, 32)
	if !ok {
		return "", 0, errors.New("pda")
	}
	suffix := []byte("ProgramDerivedAddress")
	for bump := 255; bump >= 0; bump-- {
		hash := sha256.New()
		for _, seed := range seeds {
			_, _ = hash.Write(seed)
		}
		_, _ = hash.Write([]byte{byte(bump)})
		_, _ = hash.Write(program)
		_, _ = hash.Write(suffix)
		candidate := hash.Sum(nil)
		if !localIsOnCurveZIP215(candidate) {
			return bridgeBase58Encode(candidate), uint8(bump), nil
		}
	}
	return "", 0, errors.New("pda")
}

func localAssociatedTokenAddress(owner, mint string, allowOwnerOffCurve bool) (string, error) {
	ownerAddress, ownerBytes, err := localCanonicalSolanaAddress(owner)
	if err != nil || ownerAddress == "" {
		return "", errors.New("ata")
	}
	_, mintBytes, err := localCanonicalSolanaAddress(mint)
	if err != nil {
		return "", errors.New("ata")
	}
	if !allowOwnerOffCurve && !localIsOnCurveZIP215(ownerBytes) {
		return "", errors.New("ata")
	}
	address, _, err := localFindProgramAddress([][]byte{ownerBytes, mustBase58Bytes(localSolanaTokenProgram), mintBytes}, localSolanaAssociatedTokenProgram)
	return address, err
}

func mustBase58Bytes(value string) []byte {
	bytes, _ := bridgeBase58Decode(value, 32)
	return bytes
}

func mustLocalUint64(value string) uint64 {
	parsed, _ := strconv.ParseUint(value, 10, 64)
	return parsed
}
