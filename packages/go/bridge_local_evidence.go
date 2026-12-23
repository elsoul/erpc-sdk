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
	value, err := localInteger(node, "slot")
	if err != nil || value < 0 {
		return 0, errors.New("slot")
	}
	return uint64(value), nil
}

func localParseRPCAccount(node *bridgeJSONNode) (data []byte, owner string, err error) {
	if node == nil || node.objectEntries == nil {
		return nil, "", errors.New("account")
	}
	executable, executablePresent := localObjectValue(node, "executable")
	if !executablePresent || executable != false {
		return nil, "", errors.New("account")
	}
	dataNode, err := localRequiredNode(node, "data")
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
	data, err = localBase64Decode(dataValue, 16*1024, true)
	if err != nil {
		return nil, "", err
	}
	ownerValue, err := localString(node, "owner", false)
	if err != nil {
		return nil, "", errors.New("account")
	}
	owner, _, err = localCanonicalSolanaAddress(ownerValue)
	if err != nil {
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
		chainRoot, err := localRPCRequest(ctx, runtime, config, "eth_chainId", "[]")
		if err != nil {
			return localSourceRPCResult{}, err
		}
		chainResult, resultErr := localRPCResultNode(chainRoot)
		if resultErr != nil {
			return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
		}
		chainID := localScalarString(chainResult)
		if strings.ToLower(chainID) != "0x1" {
			return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
		}
		addresses := []string{bridgeEthereumForwarder, facts.swiftContract}
		if plan.SourceSwap.Kind == "evm-router" {
			addresses = append(addresses, plan.SourceSwap.RouterAddress)
		}
		code := make([]MayanSwiftV2LocalEVMCodeEvidence, 0, len(addresses))
		for _, address := range addresses {
			params := "[" + strconv.Quote(strings.ToLower(address)) + ",\"latest\"]"
			root, callErr := localRPCRequest(ctx, runtime, config, "eth_getCode", params)
			if callErr != nil {
				return localSourceRPCResult{}, callErr
			}
			result := mustLocalRPCResult(root)
			bytecode, ok := result.value.(string)
			if !ok {
				return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
			}
			bytesValue, decodeErr := localHexBytesFromProvider(bytecode)
			if decodeErr != nil || len(bytesValue) == 0 {
				return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
			}
			normalized, normalizeErr := localNormalizeEVMAddress(address)
			if normalizeErr != nil {
				return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
			}
			code = append(code, MayanSwiftV2LocalEVMCodeEvidence{Address: normalized, Keccak256: "0x" + localKeccakHex(bytesValue)})
		}
		return localSourceRPCResult{Evidence: MayanSwiftV2LocalSourceRPCEvidence{Kind: "evm", RPCChainID: "0x1", Code: code}}, nil
	}
	genesisRoot, err := localRPCRequest(ctx, runtime, config, "getGenesisHash", "[]")
	if err != nil {
		return localSourceRPCResult{}, err
	}
	genesis := localScalarString(mustLocalRPCResult(genesisRoot))
	if genesis != localSolanaMainnetGenesis {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	blockhashRoot, err := localRPCRequest(ctx, runtime, config, "getLatestBlockhash", "[{\"commitment\":\"confirmed\"}]")
	if err != nil {
		return localSourceRPCResult{}, err
	}
	blockhashResult, err := localRPCResultNode(blockhashRoot)
	if err != nil || blockhashResult.objectEntries == nil {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	blockhashContext, err := localRequiredNode(blockhashResult, "context")
	if err != nil {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	blockhashValue, err := localRequiredNode(blockhashResult, "value")
	if err != nil {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	blockhashSlot, err := localParseRPCSlot(blockhashContext)
	if err != nil {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	recentBlockhash, err := localString(blockhashValue, "blockhash", false)
	if err != nil {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	if _, _, err := localCanonicalSolanaAddress(recentBlockhash); err != nil {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	lastValid, err := localInteger(blockhashValue, "lastValidBlockHeight")
	if err != nil || lastValid < 0 {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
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
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	addressJSON, _ := json.Marshal(altAddresses)
	params := "[" + string(addressJSON) + ",{\"encoding\":\"base64\",\"commitment\":\"confirmed\",\"minContextSlot\":" + strconv.FormatUint(blockhashSlot, 10) + "}]"
	accountsRoot, err := localRPCRequest(ctx, runtime, config, "getMultipleAccounts", params)
	if err != nil {
		return localSourceRPCResult{}, err
	}
	accountsResult, err := localRPCResultNode(accountsRoot)
	if err != nil || accountsResult.objectEntries == nil {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	accountContext, err := localRequiredNode(accountsResult, "context")
	if err != nil {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	accountValues, err := localRequiredNode(accountsResult, "value")
	if err != nil || accountValues.arrayItems == nil || len(accountValues.arrayItems) != len(altAddresses) {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	accountSlot, err := localParseRPCSlot(accountContext)
	if err != nil || accountSlot < blockhashSlot {
		return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
	}
	lookupTables := make([]localSolanaLookupTable, len(altAddresses))
	evidenceTables := make([]MayanSwiftV2LocalLookupTableEvidence, len(altAddresses))
	for index, accountNode := range accountValues.arrayItems {
		data, owner, parseErr := localParseRPCAccount(accountNode)
		if parseErr != nil {
			return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
		}
		lookupTables[index], parseErr = localDecodeLookupTable(altAddresses[index], data, owner, accountSlot)
		if parseErr != nil {
			return localSourceRPCResult{}, localError(BridgeSourceRPCInvalidResponse)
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
