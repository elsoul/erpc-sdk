package erpc

// Evidence read from the source chain before a local build.

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
)

type localSourceRPCResult struct {
	Evidence        MayanSwiftV2LocalSourceRPCEvidence
	LookupTables    []localSolanaLookupTable
	RecentBlockhash string
}

func localParseRPCSlot(node *bridgeJSONNode) (uint64, error) {
	value, err := bridgeProviderInteger(node, "slot")
	if err != nil || value < 0 {
		return 0, errors.New("slot")
	}
	return uint64(value), nil
}

func localParseRPCAccount(node *bridgeJSONNode) (data []byte, owner string, err error) {
	if node == nil || node.objectEntries == nil {
		return nil, "", errors.New("account")
	}
	executable, executablePresent := bridgeObjectValue(node, "executable")
	if !executablePresent || executable != false {
		return nil, "", errors.New("account")
	}
	dataNode, err := bridgeRequiredNode(node, "data")
	if err != nil || dataNode.arrayItems == nil || len(dataNode.arrayItems) != 2 {
		return nil, "", errors.New("account")
	}
	dataValue, ok := dataNode.arrayItems[0].value.(string)
	if !ok {
		return nil, "", errors.New("account")
	}
	encodingValue, ok := dataNode.arrayItems[1].value.(string)
	if !ok || encodingValue != "base64" {
		return nil, "", errors.New("account")
	}
	data, err = localBase64Decode(dataValue, 16*1024)
	if err != nil {
		return nil, "", err
	}
	owner, err = bridgeProviderString(node, "owner", false)
	if err != nil || !isCanonicalSolanaAddress(owner) {
		return nil, "", errors.New("account")
	}
	return data, owner, nil
}

func localDecodeLookupTable(address string, data []byte, owner string, accountContextSlot uint64) (localSolanaLookupTable, error) {
	if owner != localSolanaLookupTableOwner || len(data) < 56 || (len(data)-56)%32 != 0 {
		return localSolanaLookupTable{}, errors.New("ALT")
	}
	if binary.LittleEndian.Uint32(data[0:4]) != 1 {
		return localSolanaLookupTable{}, errors.New("ALT")
	}
	deactivation := binary.LittleEndian.Uint64(data[4:12])
	if deactivation != ^uint64(0) {
		return localSolanaLookupTable{}, errors.New("ALT")
	}
	lastExtendedSlot := binary.LittleEndian.Uint64(data[12:20])
	if lastExtendedSlot > accountContextSlot {
		return localSolanaLookupTable{}, errors.New("ALT")
	}
	lastExtendedStartIndex := int(data[20])
	authorityOption := data[21]
	if authorityOption != 0 && authorityOption != 1 {
		return localSolanaLookupTable{}, errors.New("ALT")
	}
	if data[54] != 0 || data[55] != 0 {
		return localSolanaLookupTable{}, errors.New("ALT")
	}
	if authorityOption == 0 && !bridgeAllZero(data[22:54]) {
		return localSolanaLookupTable{}, errors.New("ALT")
	}
	addresses := make([][]byte, 0, (len(data)-56)/32)
	for offset := 56; offset < len(data); offset += 32 {
		addresses = append(addresses, append([]byte(nil), data[offset:offset+32]...))
	}
	if len(addresses) > localMaxLookupTableAddresses || lastExtendedStartIndex > len(addresses) {
		return localSolanaLookupTable{}, errors.New("ALT")
	}
	activeCount := len(addresses)
	if lastExtendedSlot == accountContextSlot {
		activeCount = lastExtendedStartIndex
	}
	addresses = addresses[:activeCount]
	return localSolanaLookupTable{Address: address, Addresses: addresses}, nil
}

func localFetchSourceRPC(ctx context.Context, runtime *mayanSwiftV2LocalRuntime, facts bridgeDirection, plan MayanSwiftV2SourceSwapPlan) (localSourceRPCResult, error) {
	config, err := localRPCConfigFor(runtime, facts)
	if err != nil {
		return localSourceRPCResult{}, err
	}
	if facts.sourceChainID == bridgeEthereumChainID {
		chainID, err := localRPCRequest(ctx, runtime, config, "eth_chainId", "[]")
		if err != nil {
			return localSourceRPCResult{}, err
		}
		if strings.ToLower(localScalarString(chainID)) != "0x1" {
			return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
		}
		addresses := []string{bridgeEthereumForwarder, facts.swiftContract}
		if plan.SourceSwap.Kind == "evm-router" {
			addresses = append(addresses, plan.SourceSwap.RouterAddress)
		}
		code := make([]MayanSwiftV2LocalEVMCodeEvidence, 0, len(addresses))
		for _, address := range addresses {
			params := "[" + strconv.Quote(strings.ToLower(address)) + ",\"latest\"]"
			result, callErr := localRPCRequest(ctx, runtime, config, "eth_getCode", params)
			if callErr != nil {
				return localSourceRPCResult{}, callErr
			}
			bytesValue, decodeErr := localCanonicalHexBytes(localScalarString(result))
			if decodeErr != nil {
				return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
			}
			normalized, normalizeErr := normalizeEVMAddress(address, BridgeLocalPlanInvalid)
			if normalizeErr != nil {
				return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
			}
			code = append(code, MayanSwiftV2LocalEVMCodeEvidence{Address: normalized, Keccak256: "0x" + localKeccakHex(bytesValue)})
		}
		return localSourceRPCResult{Evidence: MayanSwiftV2LocalSourceRPCEvidence{Kind: "evm", RPCChainID: "0x1", Code: code}}, nil
	}
	genesisResult, err := localRPCRequest(ctx, runtime, config, "getGenesisHash", "[]")
	if err != nil {
		return localSourceRPCResult{}, err
	}
	genesis := localScalarString(genesisResult)
	if genesis != localSolanaMainnetGenesis {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	blockhashResult, err := localRPCRequest(ctx, runtime, config, "getLatestBlockhash", "[{\"commitment\":\"confirmed\"}]")
	if err != nil {
		return localSourceRPCResult{}, err
	}
	blockhashContext, err := bridgeRequiredNode(blockhashResult, "context")
	if err != nil {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	blockhashValue, err := bridgeRequiredNode(blockhashResult, "value")
	if err != nil {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	blockhashSlot, err := localParseRPCSlot(blockhashContext)
	if err != nil {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	recentBlockhash, err := bridgeProviderString(blockhashValue, "blockhash", false)
	if err != nil || !isCanonicalSolanaAddress(recentBlockhash) {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	lastValid, err := bridgeProviderInteger(blockhashValue, "lastValidBlockHeight")
	if err != nil || lastValid < 0 {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	providerAlts := []string{}
	if plan.SourceSwap.Kind == "solana-jupiter-v6" {
		providerAlts = append(providerAlts, plan.SourceSwap.AddressLookupTableAddresses...)
	}
	altAddresses := make([]string, 0, len(providerAlts)+1)
	seen := make(map[string]struct{}, len(providerAlts)+1)
	for _, address := range append([]string{localSolanaMayanLookupTable}, providerAlts...) {
		if _, exists := seen[address]; exists {
			continue
		}
		seen[address] = struct{}{}
		altAddresses = append(altAddresses, address)
	}
	if len(altAddresses) > localMaxLookupTables {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	addressJSON, _ := json.Marshal(altAddresses)
	params := "[" + string(addressJSON) + ",{\"encoding\":\"base64\",\"commitment\":\"confirmed\",\"minContextSlot\":" + strconv.FormatUint(blockhashSlot, 10) + "}]"
	accountsResult, err := localRPCRequest(ctx, runtime, config, "getMultipleAccounts", params)
	if err != nil {
		return localSourceRPCResult{}, err
	}
	accountContext, err := bridgeRequiredNode(accountsResult, "context")
	if err != nil {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	accountValues, err := bridgeRequiredNode(accountsResult, "value")
	if err != nil || accountValues.arrayItems == nil || len(accountValues.arrayItems) != len(altAddresses) {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	accountSlot, err := localParseRPCSlot(accountContext)
	if err != nil || accountSlot < blockhashSlot {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	lookupTables := make([]localSolanaLookupTable, len(altAddresses))
	evidenceTables := make([]MayanSwiftV2LocalLookupTableEvidence, len(altAddresses))
	for index, accountNode := range accountValues.arrayItems {
		data, owner, parseErr := localParseRPCAccount(accountNode)
		if parseErr != nil {
			return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
		}
		lookupTables[index], parseErr = localDecodeLookupTable(altAddresses[index], data, owner, accountSlot)
		if parseErr != nil {
			return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
		}
		evidenceTables[index] = MayanSwiftV2LocalLookupTableEvidence{Address: altAddresses[index], DataSHA256: localSHA256Hex(data)}
	}
	return localSourceRPCResult{
		Evidence: MayanSwiftV2LocalSourceRPCEvidence{
			Kind: "solana", GenesisHash: genesis, BlockhashContextSlot: strconv.FormatUint(blockhashSlot, 10),
			AccountContextSlot: strconv.FormatUint(accountSlot, 10), RecentBlockhash: recentBlockhash,
			LastValidBlockHeight: strconv.FormatInt(lastValid, 10), LookupTables: evidenceTables,
		},
		LookupTables: lookupTables, RecentBlockhash: recentBlockhash,
	}, nil
}
