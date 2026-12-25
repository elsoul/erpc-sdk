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
	// Price is in US dollars for one EURC, with eight decimals. It is 0 when the build does not
	// compare with it.
	Price int64
	// Wallet is what the wallet holds before a swap on Solana.
	Wallet *localSwapWallet
}

func localParseRPCInteger(node *bridgeJSONNode, key string) (uint64, error) {
	value, err := bridgeProviderInteger(node, key)
	if err != nil || value < 0 {
		return 0, errors.New("integer")
	}
	return uint64(value), nil
}

func localParseRPCAccount(node *bridgeJSONNode, maximumBytes int) (data []byte, owner string, executable bool, err error) {
	executable, err = bridgeProviderBool(node, "executable")
	if err != nil {
		return nil, "", false, err
	}
	dataNode, err := bridgeRequiredNode(node, "data")
	if err != nil || dataNode.arrayItems == nil || len(dataNode.arrayItems) != 2 {
		return nil, "", false, errors.New("account")
	}
	dataValue, ok := dataNode.arrayItems[0].value.(string)
	if !ok {
		return nil, "", false, errors.New("account")
	}
	encodingValue, ok := dataNode.arrayItems[1].value.(string)
	if !ok || encodingValue != "base64" {
		return nil, "", false, errors.New("account")
	}
	data, err = localBase64Decode(dataValue, maximumBytes)
	if err != nil {
		return nil, "", false, err
	}
	owner, err = bridgeProviderString(node, "owner", false)
	if err != nil || !isCanonicalSolanaAddress(owner) {
		return nil, "", false, errors.New("account")
	}
	return data, owner, executable, nil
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

// localReadAccounts returns what getMultipleAccounts says about each address, and the slot it is
// from. dataSlice is a member of the request, or empty.
func localReadAccounts(ctx context.Context, runtime *mayanSwiftV2LocalRuntime, config localRPCConfig, addresses []string, dataSlice string, minimumSlot uint64) ([]*bridgeJSONNode, uint64, error) {
	addressJSON, _ := json.Marshal(addresses)
	params := "[" + string(addressJSON) + ",{\"encoding\":\"base64\",\"commitment\":\"confirmed\"," + dataSlice + "\"minContextSlot\":" + strconv.FormatUint(minimumSlot, 10) + "}]"
	result, err := localRPCRequest(ctx, runtime, config, "getMultipleAccounts", params)
	if err != nil {
		return nil, 0, err
	}
	accountContext, contextErr := bridgeRequiredNode(result, "context")
	values, valuesErr := bridgeRequiredNode(result, "value")
	if contextErr != nil || valuesErr != nil || len(values.arrayItems) != len(addresses) {
		return nil, 0, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	slot, err := localParseRPCInteger(accountContext, "slot")
	if err != nil || slot < minimumSlot {
		return nil, 0, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	return values.arrayItems, slot, nil
}

// localReadSwapAccounts reads the accounts of a swap on Solana: what the wallet holds before it,
// and the price when the build compares with it.
func localReadSwapAccounts(ctx context.Context, runtime *mayanSwiftV2LocalRuntime, config localRPCConfig, facts bridgeDirection, plan MayanSwiftV2SourceSwapPlan, amountIn uint64, withPrice bool, minimumSlot uint64) (*localSwapWallet, int64, error) {
	wallet, err := localNewSwapWallet(plan.SwapperAddress, facts)
	if err != nil {
		return nil, 0, localStepError(err, BridgeLocalBuildInvalid)
	}
	addresses := wallet.readAddresses(plan.SourceSwap.Instructions[len(plan.SourceSwap.Instructions)-1])
	dataSlice := "\"dataSlice\":{\"offset\":0,\"length\":" + strconv.Itoa(localSolanaAccountReadBytes) + "},"
	values, _, err := localReadAccounts(ctx, runtime, config, addresses, dataSlice, minimumSlot)
	if err != nil {
		return nil, 0, err
	}
	accounts := make(map[string]*localAccountStart, len(addresses))
	for index, address := range addresses {
		if accounts[address], err = localReadAccountStart(values[index]); err != nil {
			return nil, 0, bridgeError(BridgeSourceRPCInvalidResponse)
		}
	}
	if err := wallet.read(accounts, amountIn); err != nil {
		return nil, 0, localStepError(err, BridgeLocalBuildInvalid)
	}
	if !withPrice {
		return wallet, 0, nil
	}
	price, err := localReadPythPrice(accounts[localSolanaEURCPriceAccount], runtime.clock())
	if err != nil {
		return nil, 0, localStepError(err, BridgeLocalBuildInvalid)
	}
	return wallet, price, nil
}

func localFetchSourceRPC(ctx context.Context, runtime *mayanSwiftV2LocalRuntime, facts bridgeDirection, plan MayanSwiftV2SourceSwapPlan, amountIn uint64, withPrice bool) (localSourceRPCResult, error) {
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
		var price int64
		if withPrice && plan.SourceSwap.Kind == "evm-router" {
			params := "[{\"to\":" + strconv.Quote(localEthereumEuroPriceFeed) + ",\"data\":" + strconv.Quote(localChainlinkLatestRoundDataInput) + "},\"latest\"]"
			answer, callErr := localRPCRequest(ctx, runtime, config, "eth_call", params)
			if callErr != nil {
				return localSourceRPCResult{}, callErr
			}
			if price, err = localReadChainlinkPrice(localScalarString(answer), runtime.clock()); err != nil {
				return localSourceRPCResult{}, localStepError(err, BridgeLocalBuildInvalid)
			}
		}
		return localSourceRPCResult{Evidence: MayanSwiftV2LocalSourceRPCEvidence{Kind: "evm", RPCChainID: "0x1", Code: code}, Price: price}, nil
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
	blockhashSlot, err := localParseRPCInteger(blockhashContext, "slot")
	if err != nil {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	recentBlockhash, err := bridgeProviderString(blockhashValue, "blockhash", false)
	if err != nil || !isCanonicalSolanaAddress(recentBlockhash) {
		return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
	}
	lastValid, err := localParseRPCInteger(blockhashValue, "lastValidBlockHeight")
	if err != nil {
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
	tableAccounts, accountSlot, err := localReadAccounts(ctx, runtime, config, altAddresses, "", blockhashSlot)
	if err != nil {
		return localSourceRPCResult{}, err
	}
	lookupTables := make([]localSolanaLookupTable, len(altAddresses))
	evidenceTables := make([]MayanSwiftV2LocalLookupTableEvidence, len(altAddresses))
	for index, accountNode := range tableAccounts {
		data, owner, executable, parseErr := localParseRPCAccount(accountNode, 16*1024)
		if parseErr != nil || executable {
			return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
		}
		lookupTables[index], parseErr = localDecodeLookupTable(altAddresses[index], data, owner, accountSlot)
		if parseErr != nil {
			return localSourceRPCResult{}, bridgeError(BridgeSourceRPCInvalidResponse)
		}
		evidenceTables[index] = MayanSwiftV2LocalLookupTableEvidence{Address: altAddresses[index], DataSHA256: localSHA256Hex(data)}
	}
	var price int64
	var wallet *localSwapWallet
	if plan.SourceSwap.Kind == "solana-jupiter-v6" {
		wallet, price, err = localReadSwapAccounts(ctx, runtime, config, facts, plan, amountIn, withPrice, blockhashSlot)
		if err != nil {
			return localSourceRPCResult{}, err
		}
	}
	return localSourceRPCResult{
		Evidence: MayanSwiftV2LocalSourceRPCEvidence{
			Kind: "solana", GenesisHash: genesis, BlockhashContextSlot: strconv.FormatUint(blockhashSlot, 10),
			AccountContextSlot: strconv.FormatUint(accountSlot, 10), RecentBlockhash: recentBlockhash,
			LastValidBlockHeight: strconv.FormatUint(lastValid, 10), LookupTables: evidenceTables,
		},
		LookupTables: lookupTables, RecentBlockhash: recentBlockhash, Price: price, Wallet: wallet,
	}, nil
}
