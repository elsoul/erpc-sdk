package erpc

// The route of a local build, with exact decimal amounts.

import (
	"errors"
	"fmt"
	"math"
	"math/big"
	"strconv"
	"strings"
)

func localProviderStandard(chain string) string {
	if chain == bridgeEthereumChainID {
		return "erc20"
	}
	return "spl"
}

func localParsePlainDecimal(value string) (*big.Int, error) {
	if value == "" || (len(value) > 1 && value[0] == '0' && value[1] != '.') {
		return nil, errors.New("decimal")
	}
	separator := strings.IndexByte(value, '.')
	integerPart, fractionalPart := value, ""
	if separator >= 0 {
		integerPart, fractionalPart = value[:separator], value[separator+1:]
		if fractionalPart == "" {
			return nil, errors.New("decimal")
		}
	}
	if integerPart == "" {
		return nil, errors.New("decimal")
	}
	for _, character := range integerPart {
		if character < '0' || character > '9' {
			return nil, errors.New("decimal")
		}
	}
	for _, character := range fractionalPart {
		if character < '0' || character > '9' {
			return nil, errors.New("decimal")
		}
	}
	kept := fractionalPart
	if len(kept) > 6 {
		kept = kept[:6]
	}
	kept += strings.Repeat("0", 6-len(kept))
	integer, ok := new(big.Int).SetString(integerPart, 10)
	if !ok {
		return nil, errors.New("decimal")
	}
	result := new(big.Int).Mul(integer, big.NewInt(1_000_000))
	if kept != "" {
		fraction, ok := new(big.Int).SetString(kept, 10)
		if !ok {
			return nil, errors.New("decimal")
		}
		result.Add(result, fraction)
	}
	if result.Sign() <= 0 || result.BitLen() > 64 {
		return nil, errors.New("decimal")
	}
	return result, nil
}

func localBinary64RoundedDecimalUnits(value string) (*big.Int, error) {
	number, err := strconv.ParseFloat(value, 64)
	if err != nil || math.IsNaN(number) || math.IsInf(number, 0) || number <= 0 {
		return nil, errors.New("decimal")
	}
	bits := math.Float64bits(number)
	exponent := int((bits >> 52) & 0x7ff)
	fraction := bits & ((uint64(1) << 52) - 1)
	mantissa := fraction
	binaryExponent := -1074
	if exponent != 0 {
		mantissa |= uint64(1) << 52
		binaryExponent = exponent - 1023 - 52
	}
	numerator := new(big.Int).Mul(new(big.Int).SetUint64(mantissa), big.NewInt(10_000_000))
	denominator := big.NewInt(1)
	if binaryExponent >= 0 {
		numerator.Lsh(numerator, uint(binaryExponent))
	} else {
		denominator.Lsh(denominator, uint(-binaryExponent))
	}
	quotient, remainder := new(big.Int), new(big.Int)
	quotient.QuoRem(numerator, denominator, remainder)
	if new(big.Int).Lsh(new(big.Int).Set(remainder), 1).Cmp(denominator) >= 0 {
		quotient.Add(quotient, big.NewInt(1))
	}
	result := quotient.Quo(quotient, big.NewInt(10))
	if result.Sign() <= 0 || result.BitLen() > 64 {
		return nil, errors.New("decimal")
	}
	return result, nil
}

func localExactIntermediateAmount(raw string, direct bool, amount string) (string, error) {
	exact, err := localParsePlainDecimal(raw)
	if err != nil {
		return "", err
	}
	if direct {
		parsed, parseErr := strconv.ParseUint(amount, 10, 64)
		if parseErr != nil || exact.Cmp(new(big.Int).SetUint64(parsed)) != 0 {
			return "", errors.New("decimal")
		}
		return exact.String(), nil
	}
	compatibility, err := localBinary64RoundedDecimalUnits(raw)
	if err != nil || compatibility.Cmp(exact) != 0 {
		return "", errors.New("decimal")
	}
	return exact.String(), nil
}

// localDecimalUnits validates a provider decimal lexeme against the exact
// six-decimal base-unit representation used by the normalized quote.  The
// binary64 check mirrors the pinned provider conversion so a decimal that is
// exact after truncation but rounds differently through float64 is rejected.
func localDecimalUnits(raw, canonical string) error {
	exact, err := localParsePlainDecimal(raw)
	if err != nil {
		return err
	}
	units, parseErr := strconv.ParseUint(canonical, 10, 64)
	if parseErr != nil || units == 0 || exact.Cmp(new(big.Int).SetUint64(units)) != 0 {
		return errors.New("decimal")
	}
	compatibility, compatErr := localBinary64RoundedDecimalUnits(raw)
	if compatErr != nil || compatibility.Cmp(new(big.Int).SetUint64(units)) != 0 {
		return errors.New("decimal")
	}
	return nil
}

func localValidateDestinationMinimumCompatibility(value string) error {
	parsed, err := strconv.ParseUint(value, 10, 64)
	if err != nil || parsed == 0 {
		return errors.New("minimum")
	}
	whole := parsed / 1_000_000
	fraction := parsed % 1_000_000
	decimal := fmt.Sprintf("%d.%06d", whole, fraction)
	return localDecimalUnits(decimal, value)
}

func localValidateRouteQuote(quote MayanSwiftV2Quote, quoteValidity uint64, clock func() int64) (MayanSwiftV2Quote, bridgeDirection, localParsedQuote, error) {
	normalized, facts, err := validateNormalizedBridgeQuote(quote, BridgeLocalPlanInvalid)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, localParsedQuote{}, err
	}
	if err := validateBridgeCapability(facts); err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, localParsedQuote{}, localError(BridgeLocalPlanInvalid)
	}
	rawRoot, rawErr := parseBridgeJSON(normalized.RawSignedQuoteJSON)
	if rawErr != nil || rawRoot == nil || rawRoot.objectEntries == nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, localParsedQuote{}, localError(BridgeLocalPlanInvalid)
	}
	hosted, hostedErr := validateProviderQuote(rawRoot, normalized.RawSignedQuoteJSON, MayanSwiftV2QuoteRequest{
		SourceChainID: normalized.SourceChainID, DestinationChainID: normalized.DestinationChainID,
		SourceTokenDeploymentID: normalized.SourceTokenDeploymentID, DestinationTokenDeploymentID: normalized.DestinationTokenDeploymentID,
		AmountIn: normalized.AmountIn, SlippageBps: normalized.SlippageBps,
	}, facts, normalizedBridgeConfig{quoteValidity: quoteValidity}, clock)
	if hostedErr != nil {
		if bridgeCode(hostedErr) == BridgeQuoteExpired {
			return MayanSwiftV2Quote{}, bridgeDirection{}, localParsedQuote{}, hostedErr
		}
		return MayanSwiftV2Quote{}, bridgeDirection{}, localParsedQuote{}, localError(BridgeLocalPlanInvalid)
	}
	// The hosted validator normalizes the parsed object span, while the local
	// plan deliberately retains the caller's exact raw bytes (including any
	// surrounding whitespace) for hashing and replay binding.
	hostedQuote := hosted.quote
	hostedQuote.RawSignedQuoteJSON = normalized.RawSignedQuoteJSON
	if !bridgeQuoteEqual(hostedQuote, normalized) {
		return MayanSwiftV2Quote{}, bridgeDirection{}, localParsedQuote{}, localError(BridgeLocalPlanInvalid)
	}
	parsed, err := localValidateRawQuote(normalized, facts)
	if err != nil {
		return MayanSwiftV2Quote{}, bridgeDirection{}, localParsedQuote{}, localError(BridgeLocalPlanInvalid)
	}
	return normalized, facts, parsed, nil
}

func localNormalizeContextAddresses(context MayanSwiftV2LocalContext, facts bridgeDirection) (MayanSwiftV2LocalContext, error) {
	normalized := context
	if facts.sourceChainID == bridgeEthereumChainID {
		address, err := localNormalizeEVMAddress(context.SwapperAddress)
		if err != nil {
			return MayanSwiftV2LocalContext{}, err
		}
		normalized.SwapperAddress = address
	} else {
		address, _, err := localCanonicalSolanaAddress(context.SwapperAddress)
		if err != nil {
			return MayanSwiftV2LocalContext{}, err
		}
		normalized.SwapperAddress = address
	}
	if facts.destinationChainID == bridgeEthereumChainID {
		address, err := localNormalizeEVMAddress(context.DestinationAddress)
		if err != nil {
			return MayanSwiftV2LocalContext{}, err
		}
		normalized.DestinationAddress = address
	} else {
		address, _, err := localCanonicalSolanaAddress(context.DestinationAddress)
		if err != nil {
			return MayanSwiftV2LocalContext{}, err
		}
		normalized.DestinationAddress = address
	}
	if len(context.OrderNonce) != 34 || !strings.HasPrefix(context.OrderNonce, "0x") {
		return MayanSwiftV2LocalContext{}, errors.New("nonce")
	}
	for _, character := range context.OrderNonce[2:] {
		if !((character >= '0' && character <= '9') || (character >= 'a' && character <= 'f')) {
			return MayanSwiftV2LocalContext{}, errors.New("nonce")
		}
	}
	return normalized, nil
}
