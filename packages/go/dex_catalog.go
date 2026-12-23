package erpc

import (
	"slices"
	"strings"
)

// DexNamespace identifies the source namespace used by a generated alias.
// The value is also the namespace key in DexChainIDs.
type DexNamespace string

const (
	DexNamespaceEthereum   DexNamespace = "ethereum"
	DexNamespaceSolana     DexNamespace = "solana"
	DexNamespaceAvalancheC DexNamespace = "avalancheC"
)

// PoolDefinitionFilter selects catalogued pools by exact optional fields.
// Empty fields leave the corresponding dimension unfiltered.
type PoolDefinitionFilter struct {
	ChainID           string
	TokenDeploymentID string
	AdapterKind       string
}

// The lookups share one copy of each list, and return copies of its records.
var (
	dexChainIDs     lazy[map[string]string]
	dexDeployments  lazy[[]DexDeployment]
	poolDefinitions lazy[[]PoolDefinition]
)

// GetDexDeployment returns a fresh copy of a DEX deployment by opaque ID.
// All lifecycle statuses remain visible in the returned record.
func GetDexDeployment(id string) (DexDeployment, bool) {
	if id == "" {
		return DexDeployment{}, false
	}
	for _, deployment := range dexDeployments.get(DexDeployments) {
		if deployment.DexDeploymentID == id {
			return copyDexDeployment(deployment), true
		}
	}
	return DexDeployment{}, false
}

// GetPoolDefinition returns a fresh copy of a pool definition by opaque ID.
func GetPoolDefinition(id string) (PoolDefinition, bool) {
	if id == "" {
		return PoolDefinition{}, false
	}
	for _, pool := range poolDefinitions.get(PoolDefinitions) {
		if pool.PoolDefinitionID == id {
			return copyPoolDefinition(pool), true
		}
	}
	return PoolDefinition{}, false
}

// FindPoolDefinitionByAddress returns the pool bound to an exact chain and
// address. EVM addresses are matched case-insensitively; Solana addresses are
// matched byte-for-byte as their canonical base58 text.
func FindPoolDefinitionByAddress(chainID, address string) (PoolDefinition, bool) {
	if !isKnownDexChain(chainID) || address == "" {
		return PoolDefinition{}, false
	}
	normalized := address
	if isEVMChain(chainID) {
		var ok bool
		normalized, ok = normalizeDexEVMAddress(address)
		if !ok {
			return PoolDefinition{}, false
		}
	}
	for _, pool := range poolDefinitions.get(PoolDefinitions) {
		if pool.ChainID != chainID {
			continue
		}
		candidate := pool.Address
		if isEVMChain(chainID) {
			candidate, _ = normalizeDexEVMAddress(candidate)
		}
		if candidate == normalized {
			return copyPoolDefinition(pool), true
		}
	}
	return PoolDefinition{}, false
}

// FindPoolDefinitionsByPair returns all pools for an unordered token pair.
// Results are ordered by opaque pool ID and are independent from future
// catalog reads, including nullable adapter fields.
func FindPoolDefinitionsByPair(chainID, tokenAID, tokenBID string) []PoolDefinition {
	if !isKnownDexChain(chainID) || tokenAID == "" || tokenBID == "" || tokenAID == tokenBID {
		return []PoolDefinition{}
	}
	result := make([]PoolDefinition, 0)
	for _, pool := range poolDefinitions.get(PoolDefinitions) {
		if pool.ChainID == chainID && sameUnorderedPair(tokenAID, tokenBID, pool.Token0DeploymentID, pool.Token1DeploymentID) {
			result = append(result, copyPoolDefinition(pool))
		}
	}
	sortPoolDefinitions(result)
	return result
}

// ListPoolDefinitions lists pools using exact optional filters. Unknown
// chains, token IDs, and adapter kinds simply produce an empty list.
func ListPoolDefinitions(filter PoolDefinitionFilter) []PoolDefinition {
	if filter.ChainID != "" && !isKnownDexChain(filter.ChainID) {
		return []PoolDefinition{}
	}
	if filter.TokenDeploymentID != "" && !isKnownTokenDeploymentID(filter.TokenDeploymentID) {
		return []PoolDefinition{}
	}
	if filter.AdapterKind != "" && !isKnownAdapterKind(filter.AdapterKind) {
		return []PoolDefinition{}
	}
	result := make([]PoolDefinition, 0)
	for _, pool := range poolDefinitions.get(PoolDefinitions) {
		if filter.ChainID != "" && pool.ChainID != filter.ChainID {
			continue
		}
		if filter.TokenDeploymentID != "" &&
			pool.Token0DeploymentID != filter.TokenDeploymentID &&
			pool.Token1DeploymentID != filter.TokenDeploymentID {
			continue
		}
		if filter.AdapterKind != "" && pool.Adapter.Kind != filter.AdapterKind {
			continue
		}
		result = append(result, copyPoolDefinition(pool))
	}
	sortPoolDefinitions(result)
	return result
}

func sortPoolDefinitions(pools []PoolDefinition) {
	slices.SortStableFunc(pools, func(left, right PoolDefinition) int {
		return strings.Compare(left.PoolDefinitionID, right.PoolDefinitionID)
	})
}

// GetNativeWrapDefinition returns the chain-bound native-to-wrapped mapping
// for a native token deployment ID. A wrap definition ID is not accepted.
func GetNativeWrapDefinition(nativeTokenDeploymentID string) (NativeWrapDefinition, bool) {
	if nativeTokenDeploymentID == "" {
		return NativeWrapDefinition{}, false
	}
	for _, definition := range NativeWrapDefinitions() {
		if definition.NativeTokenDeploymentID == nativeTokenDeploymentID {
			return definition, true
		}
	}
	return NativeWrapDefinition{}, false
}

func copyDexDeployment(value DexDeployment) DexDeployment {
	value.ReplacedByDexDeploymentID = copyString(value.ReplacedByDexDeploymentID)
	return value
}

func copyPoolDefinition(value PoolDefinition) PoolDefinition {
	value.Adapter.FeeNumerator = copyString(value.Adapter.FeeNumerator)
	value.Adapter.FeeDenominator = copyString(value.Adapter.FeeDenominator)
	value.ReplacedByPoolDefinitionID = copyString(value.ReplacedByPoolDefinitionID)
	return value
}

func isKnownDexChain(chainID string) bool {
	ids := dexChainIDs.get(DexChainIDs)
	return chainID == ids["ethereum"] || chainID == ids["solana"] || chainID == ids["avalancheC"]
}

func isEVMChain(chainID string) bool {
	ids := dexChainIDs.get(DexChainIDs)
	return chainID == ids["ethereum"] || chainID == ids["avalancheC"]
}

func normalizeDexEVMAddress(address string) (string, bool) {
	if !isValidEVMAddress(address) || isZeroEVMAddress(address) {
		return "", false
	}
	return strings.ToLower(address), true
}

func isKnownTokenDeploymentID(id string) bool {
	_, ok := TokenDeploymentByID(id)
	return ok
}

func isKnownAdapterKind(kind string) bool {
	for _, pool := range poolDefinitions.get(PoolDefinitions) {
		if pool.Adapter.Kind == kind {
			return true
		}
	}
	return false
}
