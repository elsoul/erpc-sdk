package erpc

// Endpoints, limits, and contract addresses of the bridge adapter, and the
// checks on what a caller passes in.

import (
	"strconv"
	"strings"
	"time"
)

const (
	bridgeDefaultBuilderEndpoint  = "https://tx-builder.mayan.finance"
	bridgeDefaultExplorerEndpoint = "https://explorer-api.mayan.finance/v3"
	bridgeDefaultTimeout          = 30 * time.Second
	bridgeDefaultQuoteValidity    = uint64(60)
	bridgeMaxResponseBytes        = 1024 * 1024
	bridgeMaxRawQuoteBytes        = 256 * 1024
	bridgeMaxJSONDepth            = 32
	bridgeMaxQuotes               = 16
	bridgeMaxSolanaWireBytes      = 1232

	bridgeEthereumChainID = TokenChainEthereumMainnet
	bridgeSolanaChainID   = TokenChainSolanaMainnet
	bridgeEthereumName    = "ethereum"
	bridgeSolanaName      = "solana"

	bridgeEthereumEURCDeployment   = "deployment-0011"
	bridgeSolanaEURCDeployment     = "deployment-0013"
	bridgeEthereumUSDCDeployment   = "deployment-0008"
	bridgeSolanaUSDCDeployment     = "deployment-0010"
	bridgeEthereumEURCAddress      = "0x1abaea1f7c830bd89acc67ec4af516284b1bc33c"
	bridgeSolanaEURCAddress        = "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr"
	bridgeEthereumUSDCAddress      = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"
	bridgeSolanaUSDCAddress        = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
	bridgeEthereumSwiftContract    = "0x40ffe85a28dc9993541449464d7529a922142960"
	bridgeSolanaSwiftProgram       = "mayan34VedncxdK2XobtvWFDXQASUTBXhUVzt2kKgny"
	bridgeEthereumForwarder        = "0x337685fdab40d39bd02028545a4ffa7d287cc3e2"
	bridgeSolanaJupiterV6          = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"
	bridgeEthereumEURCForwarderSel = "0x30dedc57"
	bridgeEthereumUSDCForwarderSel = "0xe4269fc4"
	bridgeEthereumForwarderSel     = bridgeEthereumEURCForwarderSel
	bridgeMayanUSDCMint            = "A9mUU4qviSctJVPJdBJWkb28deg915LYJKrzQ19ji3FM"
)

var bridgeBaseDependencies = []string{
	"mayan-hosted-quote-api",
	"mayan-hosted-transaction-builder",
	"mayan-hosted-source-swap-builder",
	"swift-auction-solvers",
	"relayers",
	"wormhole-guardian-messaging",
	"mayan-explorer-indexer",
}

var bridgeDirectUSDCDependencies = []string{
	"mayan-hosted-quote-api",
	"mayan-hosted-transaction-builder",
	"swift-auction-solvers",
	"relayers",
	"wormhole-guardian-messaging",
	"mayan-explorer-indexer",
}

func validateBridgeQuoteRequest(request MayanSwiftV2QuoteRequest) (MayanSwiftV2QuoteRequest, bridgeDirection, error) {
	amount, err := normalizePositiveUint64(request.AmountIn, BridgeInvalidArgument)
	if err != nil {
		return MayanSwiftV2QuoteRequest{}, bridgeDirection{}, err
	}
	if request.SlippageBps > 500 {
		return MayanSwiftV2QuoteRequest{}, bridgeDirection{}, bridgeError(BridgeInvalidArgument)
	}
	facts, err := bridgeDirectionFacts(request.SourceChainID, request.DestinationChainID, request.SourceTokenDeploymentID, request.DestinationTokenDeploymentID)
	if err != nil {
		return MayanSwiftV2QuoteRequest{}, bridgeDirection{}, err
	}
	if err := validateBridgeCapability(facts); err != nil {
		return MayanSwiftV2QuoteRequest{}, bridgeDirection{}, err
	}
	request.AmountIn = amount
	return request, facts, nil
}

func normalizePositiveUint64(value string, code BridgeErrorCode) (string, error) {
	if value == "" || len(value) > 20 || (len(value) > 1 && value[0] == '0') {
		return "", bridgeError(code)
	}
	for _, character := range value {
		if character < '0' || character > '9' {
			return "", bridgeError(code)
		}
	}
	parsed, err := strconv.ParseUint(value, 10, 64)
	if err != nil || parsed == 0 {
		return "", bridgeError(code)
	}
	return value, nil
}

func normalizeCanonicalUint64(value string, code BridgeErrorCode) (string, uint64, error) {
	if value == "" || len(value) > 20 || (len(value) > 1 && value[0] == '0') {
		return "", 0, bridgeError(code)
	}
	for _, character := range value {
		if character < '0' || character > '9' {
			return "", 0, bridgeError(code)
		}
	}
	parsed, err := strconv.ParseUint(value, 10, 64)
	if err != nil {
		return "", 0, bridgeError(code)
	}
	return value, parsed, nil
}

func isEVMAddress(value string) bool {
	if len(value) != 42 || value[0] != '0' || value[1] != 'x' {
		return false
	}
	for _, character := range value[2:] {
		if !bridgeIsHexDigit(byte(character)) {
			return false
		}
	}
	return true
}

func bridgeIsZeroEVMAddress(value string) bool {
	if !isEVMAddress(value) {
		return false
	}
	for _, character := range value[2:] {
		if character != '0' {
			return false
		}
	}
	return true
}

func normalizeEVMAddress(value string, code BridgeErrorCode) (string, error) {
	if !isEVMAddress(value) || bridgeIsZeroEVMAddress(value) {
		return "", bridgeError(code)
	}
	return "0x" + strings.ToLower(value[2:]), nil
}

func bridgeIsHexDigit(value byte) bool {
	return value >= '0' && value <= '9' || value >= 'a' && value <= 'f' || value >= 'A' && value <= 'F'
}

func providerAddressEquals(value, expected string) bool {
	if isEVMAddress(value) {
		return strings.EqualFold(value, expected)
	}
	return value == expected
}

func providerWireStandard(f bridgeDirection) string {
	if f.sourceChainID == bridgeEthereumChainID {
		return "erc20"
	}
	return "spl"
}

func isHexSized(value string, hexDigits int) bool {
	if len(value) != 2+hexDigits || value[0] != '0' || value[1] != 'x' {
		return false
	}
	for i := 2; i < len(value); i++ {
		if !bridgeIsHexDigit(value[i]) {
			return false
		}
	}
	return true
}
