package erpc

// The pools, tokens, and contracts that swap quotes and executions support, and
// the checks that match a request against them.

import (
	"encoding/json"
	"strings"
)

const supportedQuoteAdapter = "evm-constant-product-v2"

type supportedQuoteCapability struct {
	chainID          string
	dexDeploymentID  string
	factoryAddress   string
	poolDefinitionID string
	poolAddress      string
	token0ID         string
	token0Address    string
	token0Decimals   uint8
	token1ID         string
	token1Address    string
	token1Decimals   uint8
	adapterKind      string
	feeNumerator     string
	feeDenominator   string
}

// Swap eligibility is deliberately a handwritten, reviewed boundary. Catalog
// growth can add lookup and ranking records without granting RPC quote access.
var supportedQuoteCapabilities = []supportedQuoteCapability{
	{
		chainID:          "eip155:1",
		dexDeploymentID:  "dex-deployment-0001",
		factoryAddress:   "0x5c69bee701ef814a2b6a3edd4b1652cb9cc5aa6f",
		poolDefinitionID: "pool-0001",
		poolAddress:      "0xb4e16d0168e52d35cacd2c6185b44281ec28c9dc",
		token0ID:         "deployment-0008",
		token0Address:    "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
		token0Decimals:   6,
		token1ID:         "deployment-0002",
		token1Address:    "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
		token1Decimals:   18,
		adapterKind:      supportedQuoteAdapter,
		feeNumerator:     "3",
		feeDenominator:   "1000",
	},
	{
		chainID:          "eip155:43114",
		dexDeploymentID:  "dex-deployment-0002",
		factoryAddress:   "0x9ad6c38be94206ca50bb0d90783181662f0cfa10",
		poolDefinitionID: "pool-0002",
		poolAddress:      "0xf4003f4efbe8691b60249e6afbd307abe7758adb",
		token0ID:         "deployment-0004",
		token0Address:    "0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7",
		token0Decimals:   18,
		token1ID:         "deployment-0009",
		token1Address:    "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e",
		token1Decimals:   6,
		adapterKind:      supportedQuoteAdapter,
		feeNumerator:     "3",
		feeDenominator:   "1000",
	},
}

func matchesSupportedQuoteCapability(pool PoolDefinition, dex DexDeployment, input, output TokenDeployment) bool {
	var capability *supportedQuoteCapability
	for index := range supportedQuoteCapabilities {
		candidate := &supportedQuoteCapabilities[index]
		if candidate.poolDefinitionID == pool.PoolDefinitionID {
			capability = candidate
			break
		}
	}
	if capability == nil {
		return false
	}
	if input.RepresentationKind == TokenRepresentationUnclassified || output.RepresentationKind == TokenRepresentationUnclassified {
		return false
	}

	matchesToken := func(token TokenDeployment, deploymentID, address string, decimals uint8) bool {
		return string(token.ChainID) == capability.chainID &&
			token.DeploymentID == deploymentID &&
			token.Address != nil &&
			*token.Address == address &&
			token.Decimals == decimals &&
			token.Standard == TokenStandardERC20
	}

	return pool.ChainID == capability.chainID &&
		pool.DexDeploymentID == capability.dexDeploymentID &&
		pool.Address == capability.poolAddress &&
		pool.Token0DeploymentID == capability.token0ID &&
		pool.Token1DeploymentID == capability.token1ID &&
		dex.ChainID == capability.chainID &&
		dex.DexDeploymentID == capability.dexDeploymentID &&
		dex.ProgramAddress == capability.factoryAddress &&
		dex.AdapterKind == capability.adapterKind &&
		pool.Adapter.Kind == capability.adapterKind &&
		pool.Adapter.FeeNumerator != nil &&
		*pool.Adapter.FeeNumerator == capability.feeNumerator &&
		pool.Adapter.FeeDenominator != nil &&
		*pool.Adapter.FeeDenominator == capability.feeDenominator &&
		((matchesToken(input, capability.token0ID, capability.token0Address, capability.token0Decimals) ||
			matchesToken(input, capability.token1ID, capability.token1Address, capability.token1Decimals)) &&
			(matchesToken(output, capability.token0ID, capability.token0Address, capability.token0Decimals) ||
				matchesToken(output, capability.token1ID, capability.token1Address, capability.token1Decimals)))
}

func generatedSwapExecutionCapabilities() []swapExecutionCapability {
	var capabilities []swapExecutionCapability
	if err := json.Unmarshal([]byte(swapExecutionCapabilitiesJSON), &capabilities); err != nil {
		return nil
	}
	return capabilities
}

var swapExecutionCapabilities = generatedSwapExecutionCapabilities()

func executionCapabilityFor(normalized normalizedExecutionRequest) (swapExecutionCapability, error) {
	for _, capability := range swapExecutionCapabilities {
		if capability.PoolDefinitionID != normalized.normalized.poolDefinitionID {
			continue
		}
		if executionCapabilityMatches(capability, normalized) {
			return capability, nil
		}
		return swapExecutionCapability{}, executionDomainError(SwapExecutionUnsupported)
	}
	return swapExecutionCapability{}, executionDomainError(SwapExecutionUnsupported)
}

func executionCapabilityMatches(capability swapExecutionCapability, execution normalizedExecutionRequest) bool {
	normalized := execution.normalized
	if !matchesSupportedQuoteCapability(normalized.pool, normalized.dex, normalized.input, normalized.output) {
		return false
	}
	if capability.SwapExecutionCapabilityID == "" || capability.Status != "active" || capability.ChainID != normalized.pool.ChainID || capability.DexDeploymentID != normalized.pool.DexDeploymentID || capability.PoolDefinitionID != normalized.pool.PoolDefinitionID {
		return false
	}
	if capability.RouterKind != "uniswap-v2-router02" && capability.RouterKind != "joe-v1-router02" {
		return false
	}
	if capability.AdapterKind != supportedQuoteAdapter || capability.FunctionKind != "exact-input-erc20-to-erc20" || capability.FunctionSignature != swapExecutionFunctionSignature || capability.FunctionSelector != swapExecutionFunctionSelector {
		return false
	}
	if !isExecutionAddress(capability.FactoryAddress) || !isExecutionAddress(capability.RouterAddress) || !isExecutionAddress(capability.WrappedNativeTokenAddress) || !isExecutionSelector(capability.WrappedNativeFunctionSelector) || !isExecutionSelector(capability.FunctionSelector) {
		return false
	}
	if capability.FactoryAddress != normalized.dex.ProgramAddress || normalized.dex.AdapterKind != capability.AdapterKind || normalized.dex.Status != "active" || normalized.pool.Status != "active" || normalized.pool.Adapter.Kind != capability.AdapterKind {
		return false
	}
	if normalized.pool.Adapter.FeeNumerator == nil || *normalized.pool.Adapter.FeeNumerator != "3" || normalized.pool.Adapter.FeeDenominator == nil || *normalized.pool.Adapter.FeeDenominator != "1000" {
		return false
	}
	if normalized.pool.Token0DeploymentID != capability.Token0DeploymentID || normalized.pool.Token1DeploymentID != capability.Token1DeploymentID {
		return false
	}
	token0, ok0 := TokenDeploymentByID(capability.Token0DeploymentID)
	token1, ok1 := TokenDeploymentByID(capability.Token1DeploymentID)
	wrapped, okWrapped := TokenDeploymentByID(capability.WrappedNativeTokenDeploymentID)
	if !ok0 || !ok1 || !okWrapped || !executionCatalogTokenMatches(token0, capability.ChainID, capability.Token0DeploymentID, capability.Token0Address, capability.Token0Standard) || !executionCatalogTokenMatches(token1, capability.ChainID, capability.Token1DeploymentID, capability.Token1Address, capability.Token1Standard) {
		return false
	}
	if !executionCatalogTokenMatches(wrapped, capability.ChainID, capability.WrappedNativeTokenDeploymentID, capability.WrappedNativeTokenAddress, "erc20") {
		return false
	}
	if wrapped.Status != TokenStatusActive {
		return false
	}
	if !executionCatalogTokenMatches(normalized.input, capability.ChainID, normalized.input.DeploymentID, executionTokenAddressForCapability(normalized.input), "erc20") || !executionCatalogTokenMatches(normalized.output, capability.ChainID, normalized.output.DeploymentID, executionTokenAddressForCapability(normalized.output), "erc20") {
		return false
	}
	if !executionInputOutputMatch(normalized.input, capability) || !executionInputOutputMatch(normalized.output, capability) {
		return false
	}
	for _, definition := range NativeWrapDefinitions() {
		if definition.ChainID == capability.ChainID && definition.WrappedTokenDeploymentID == capability.WrappedNativeTokenDeploymentID {
			return definition.Status == "active"
		}
	}
	return false
}

func executionCatalogTokenMatches(token TokenDeployment, chainID, deploymentID, address, standard string) bool {
	return string(token.ChainID) == chainID && token.DeploymentID == deploymentID && token.Status == TokenStatusActive && token.Standard == TokenStandard(standard) && token.Address != nil && strings.EqualFold(*token.Address, address)
}

func executionTokenAddressForCapability(token TokenDeployment) string {
	if token.Address == nil {
		return ""
	}
	return strings.ToLower(*token.Address)
}

func executionInputOutputMatch(token TokenDeployment, capability swapExecutionCapability) bool {
	if token.Address == nil || token.Standard != TokenStandardERC20 || token.Status != TokenStatusActive || string(token.ChainID) != capability.ChainID {
		return false
	}
	return (token.DeploymentID == capability.Token0DeploymentID && strings.EqualFold(*token.Address, capability.Token0Address) && capability.Token0Standard == "erc20") || (token.DeploymentID == capability.Token1DeploymentID && strings.EqualFold(*token.Address, capability.Token1Address) && capability.Token1Standard == "erc20")
}

func isExecutionAddress(value string) bool {
	return evmAddressPattern.MatchString(value) && strings.ToLower(value) != "0x"+strings.Repeat("0", 40)
}

func isExecutionSelector(value string) bool {
	return len(value) == 10 && hexBytesPattern.MatchString(value)
}
