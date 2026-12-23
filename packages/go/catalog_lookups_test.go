package erpc

import (
	"reflect"
	"slices"
	"testing"
)

// The lookups read one shared list of each catalog. What they return must not
// point into it, or a caller could change a later answer.
func TestCatalogLookupsReturnTheirOwnCopies(t *testing.T) {
	for _, asset := range TokenAssets() {
		checkCopies(t, asset, func() (TokenAsset, bool) { return TokenAssetByID(asset.AssetID) })
	}
	for _, deployment := range TokenDeployments() {
		checkCopies(t, deployment, func() (TokenDeployment, bool) { return TokenDeploymentByID(deployment.DeploymentID) })
		if deployment.Address == nil {
			checkCopies(t, deployment, func() (TokenDeployment, bool) { return NativeTokenDeployment(deployment.ChainID) })
		} else {
			checkCopies(t, deployment, func() (TokenDeployment, bool) {
				return FindTokenDeploymentByAddress(deployment.ChainID, *deployment.Address)
			})
		}
		sameSymbol := slices.DeleteFunc(TokenDeployments(), func(other TokenDeployment) bool {
			return other.ChainID != deployment.ChainID || other.Symbol != deployment.Symbol
		})
		checkCopies(t, sameSymbol, func() ([]TokenDeployment, bool) {
			return FindTokenDeploymentsBySymbol(deployment.ChainID, deployment.Symbol), true
		})
	}
	checkCopies(t, TokenDeployments(), func() ([]TokenDeployment, bool) {
		return ListTokenDeployments(TokenDeploymentFilter{}), true
	})

	for _, deployment := range DexDeployments() {
		checkCopies(t, deployment, func() (DexDeployment, bool) { return GetDexDeployment(deployment.DexDeploymentID) })
	}
	for _, pool := range PoolDefinitions() {
		checkCopies(t, pool, func() (PoolDefinition, bool) { return GetPoolDefinition(pool.PoolDefinitionID) })
		checkCopies(t, pool, func() (PoolDefinition, bool) { return FindPoolDefinitionByAddress(pool.ChainID, pool.Address) })
		samePair := slices.DeleteFunc(PoolDefinitions(), func(other PoolDefinition) bool {
			return other.ChainID != pool.ChainID ||
				!sameUnorderedPair(other.Token0DeploymentID, other.Token1DeploymentID, pool.Token0DeploymentID, pool.Token1DeploymentID)
		})
		checkCopies(t, samePair, func() ([]PoolDefinition, bool) {
			return FindPoolDefinitionsByPair(pool.ChainID, pool.Token0DeploymentID, pool.Token1DeploymentID), true
		})
	}
	checkCopies(t, PoolDefinitions(), func() ([]PoolDefinition, bool) {
		return ListPoolDefinitions(PoolDefinitionFilter{}), true
	})
}

// checkCopies asks twice. Each answer is the record of the catalog, and no
// pointer is in both.
func checkCopies[T any](t *testing.T, want T, lookup func() (T, bool)) {
	t.Helper()
	pointers := make(map[uintptr]bool)
	for range 2 {
		got, ok := lookup()
		if !ok || !reflect.DeepEqual(got, want) {
			t.Fatalf("a lookup returned %+v, want %+v", got, want)
		}
		visitPointers(reflect.ValueOf(got), func(pointer uintptr) {
			if pointers[pointer] {
				t.Fatalf("two answers share an optional value of %+v", want)
			}
			pointers[pointer] = true
		})
	}
}

func visitPointers(value reflect.Value, visit func(pointer uintptr)) {
	switch value.Kind() {
	case reflect.Pointer:
		if !value.IsNil() {
			visit(value.Pointer())
		}
	case reflect.Slice:
		for index := range value.Len() {
			visitPointers(value.Index(index), visit)
		}
	case reflect.Struct:
		for index := range value.NumField() {
			visitPointers(value.Field(index), visit)
		}
	}
}
