package erpc

import (
	"encoding/json"
	"strings"
	"testing"
)

// A plan names its empty list of lookup tables, as the contract says. An older plan does not, and
// gob leaves out every empty list. Both come back as nil.
func TestAPlanMayHaveNilInPlaceOfAnEmptyList(t *testing.T) {
	fixture := loadGoLocalFixture(t)
	quotes := goLocalBaseQuotes(t, fixture)
	prepare := goLocalCase(t, fixture, "prepare-eurc-solana-to-ethereum")
	prepare.Mutation = map[string]any{"kind": "source-swap-response-set", "path": "addressLookupTableAddresses", "value": []any{}}
	prepared, _, _ := goLocalRunCase(t, fixture, prepare, quotes, nil)
	encoded, err := json.Marshal(prepared["value"])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(encoded), `"addressLookupTableAddresses":[]`) {
		t.Errorf("the list of lookup tables is not in %s", encoded)
	}
	plan := goBridgeCheckRead[MayanSwiftV2SourceSwapPlan](t, string(encoded))
	plan.SourceSwap.AddressLookupTableAddresses, plan.SourceSwap.Instructions[0].Accounts = nil, nil
	build := goLocalCase(t, fixture, "build-eurc-solana-to-ethereum")
	build.RPCMockIDs = []string{"rpc-solana-genesis", "rpc-solana-blockhash", "rpc-solana-accounts-fixed", "rpc-solana-swap-accounts"}
	built, _, _ := goLocalRunCase(t, fixture, build, quotes, map[string]MayanSwiftV2SourceSwapPlan{prepare.CaseID: plan})
	if built["kind"] != "success" {
		t.Fatalf("a build with this plan: %v", built)
	}
	mustSameJSON(t, goLocalMap(t, built["value"])["sourceSwapPlan"], prepared["value"])
}

// YAML writes nil as an empty list, and reads it back as one.
func TestAPlanMayHaveAnEmptyListInPlaceOfNil(t *testing.T) {
	fixture := loadGoLocalFixture(t)
	build := goLocalCase(t, fixture, "build-eurc-ethereum-to-solana")
	plans := goLocalBasePlans(t, fixture)
	plan := plans[*build.SourceSwapPlanRef]
	plan.SourceSwap.Instructions = []MayanSwiftV2LocalSourceSwapInstruction{}
	plan.SourceSwap.AddressLookupTableAddresses = []string{}
	plans[*build.SourceSwapPlanRef] = plan
	built, _, _ := goLocalRunCase(t, fixture, build, goLocalBaseQuotes(t, fixture), plans)
	mustSameJSON(t, built, build.Expected)
}

// A caller may change the plan that a build gives back. Its own plan stays as it is.
func TestACopyOfAPlanSharesNoListWithIt(t *testing.T) {
	accounts := []MayanSwiftV2LocalSourceSwapInstructionAccount{{Pubkey: "own"}}
	plan := MayanSwiftV2LocalSourceSwapPlan{
		Instructions:                []MayanSwiftV2LocalSourceSwapInstruction{{ProgramID: "own", Accounts: accounts}},
		AddressLookupTableAddresses: []string{"own"},
	}
	copied := localCloneSourceSwapPlan(plan)
	copied.AddressLookupTableAddresses[0] = "changed"
	copied.Instructions[0].Accounts[0].Pubkey = "changed"
	copied.Instructions[0].ProgramID = "changed"
	if plan.AddressLookupTableAddresses[0] != "own" || accounts[0].Pubkey != "own" || plan.Instructions[0].ProgramID != "own" {
		t.Errorf("the plan of the caller has changed: %+v", plan)
	}
}
