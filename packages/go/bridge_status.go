package erpc

// Status of an order as the provider indexed it.

import (
	"context"
	"net/http"
	"strings"
)

func isEVMHash(value string) bool { return isHexSized(value, 64) }

func bridgeEscapePathSegment(value string) string {
	var result strings.Builder
	const hex = "0123456789ABCDEF"
	for i := 0; i < len(value); i++ {
		character := value[i]
		if character >= 'a' && character <= 'z' || character >= 'A' && character <= 'Z' || character >= '0' && character <= '9' || strings.ContainsRune("-._~", rune(character)) {
			result.WriteByte(character)
		} else {
			result.WriteByte('%')
			result.WriteByte(hex[character>>4])
			result.WriteByte(hex[character&0x0f])
		}
	}
	return result.String()
}

func normalizeStatusRequest(request MayanSwiftV2StatusRequest) (MayanSwiftV2StatusRequest, error) {
	if request.SourceChainID == bridgeEthereumChainID {
		if !isEVMHash(request.SourceTransactionHash) {
			return MayanSwiftV2StatusRequest{}, bridgeError(BridgeInvalidArgument)
		}
		request.SourceTransactionHash = strings.ToLower(request.SourceTransactionHash)
		return request, nil
	}
	if request.SourceChainID == bridgeSolanaChainID {
		if !isCanonicalSolanaSignature(request.SourceTransactionHash) {
			return MayanSwiftV2StatusRequest{}, bridgeError(BridgeInvalidArgument)
		}
		return request, nil
	}
	return MayanSwiftV2StatusRequest{}, bridgeError(BridgeUnsupportedRoute)
}

func isCanonicalSolanaSignature(value string) bool {
	_, ok := bridgeBase58Decode(value, 64)
	return ok
}

func (c *MayanSwiftV2BridgeClient) GetStatus(ctx context.Context, request MayanSwiftV2StatusRequest) (MayanSwiftV2Status, error) {
	normalized, err := normalizeStatusRequest(request)
	if err != nil {
		return MayanSwiftV2Status{}, err
	}
	endpoint := bridgeEndpointPath(c.config.get().explorerEndpoint, "/swap/trx/"+bridgeEscapePathSegment(normalized.SourceTransactionHash))
	response, err := c.providerJSON(ctx, endpoint, http.MethodGet, "", false, bridgeStatusOperation)
	if err != nil {
		return MayanSwiftV2Status{}, err
	}
	if response.root.objectEntries == nil {
		return MayanSwiftV2Status{}, bridgeError(BridgeProviderInvalidResponse)
	}
	clientStatus, err := bridgeProviderString(response.root, "clientStatus", false)
	if err != nil || len(clientStatus) > 128 {
		return MayanSwiftV2Status{}, bridgeError(BridgeProviderInvalidResponse)
	}
	var providerStatus *string
	if value, present := bridgeObjectValue(response.root, "status"); present {
		if value != nil {
			text, ok := value.(string)
			if !ok || len(text) > 1024 {
				return MayanSwiftV2Status{}, bridgeError(BridgeProviderInvalidResponse)
			}
			providerStatus = &text
		}
	}
	state := "unknown"
	switch clientStatus {
	case "INPROGRESS":
		state = "in-progress"
	case "COMPLETED":
		state = "completed"
	case "REFUNDED":
		state = "refunded"
	}
	return MayanSwiftV2Status{StatusKind: "mayan-explorer-index", ProviderID: "mayan-swift-v2", SourceChainID: normalized.SourceChainID, SourceTransactionHash: normalized.SourceTransactionHash, State: state, ProviderClientStatus: clientStatus, ProviderStatus: providerStatus, StatusVerification: "provider-indexed-not-locally-verified", RawProviderStatusJSON: response.text}, nil
}
