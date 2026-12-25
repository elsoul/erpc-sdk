package erpc

// EVM and Solana addresses, and the program addresses derived from them.

import (
	"crypto/sha256"
	"errors"
	"math/big"
	"strconv"

	"filippo.io/edwards25519"
)

func localNativeAddressBytes(value, chain string) ([]byte, error) {
	if chain == bridgeEthereumChainID {
		return localWordAddress(value)
	}
	bytes, ok := bridgeBase58Decode(value, 32)
	if !ok {
		return nil, bridgeError(BridgeLocalPlanInvalid)
	}
	return bytes, nil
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
	ownerBytes, ownerOK := bridgeBase58Decode(owner, 32)
	mintBytes, mintOK := bridgeBase58Decode(mint, 32)
	if !ownerOK || !mintOK {
		return "", errors.New("ata")
	}
	if !allowOwnerOffCurve && !localIsOnCurveZIP215(ownerBytes) {
		return "", errors.New("ata")
	}
	address, _, err := localFindProgramAddress([][]byte{ownerBytes, mustBase58Bytes(localSolanaTokenProgram), mintBytes}, localSolanaAssociatedTokenProgram)
	return address, err
}

// localStateAccounts returns the account that holds an order on Solana, and its
// USDC token account.
func localStateAccounts(orderHash string, facts bridgeDirection) (state, stateToken string, err error) {
	state, _, err = localFindProgramAddress([][]byte{[]byte("STATE_SOURCE"), mustLocalHexBytes(orderHash), localWriteUint16LE(2)}, bridgeSolanaSwiftProgram)
	if err != nil {
		return "", "", err
	}
	stateToken, err = localAssociatedTokenAddress(state, facts.sourceUSDCAddress, true)
	return state, stateToken, err
}

func mustBase58Bytes(value string) []byte {
	bytes, _ := bridgeBase58Decode(value, 32)
	return bytes
}

func mustLocalUint64(value string) uint64 {
	parsed, _ := strconv.ParseUint(value, 10, 64)
	return parsed
}

func localBigUint64(value string) *big.Int { return new(big.Int).SetUint64(mustLocalUint64(value)) }
