package swqos

import (
	"slices"
	"testing"
)

func TestTipRecipientReturnsAListedAccount(t *testing.T) {
	listed := TipRecipients()
	for range 1000 {
		if picked := TipRecipient(); !slices.Contains(listed, picked) {
			t.Fatalf("TipRecipient() = %q, which TipRecipients() does not list", picked)
		}
	}
}

func TestTipRecipientSpreadsAcrossTheAccounts(t *testing.T) {
	// With ten accounts, 1,000 draws that all land on one account have a
	// chance of 10^-999, so this does not flake.
	seen := map[string]bool{}
	for range 1000 {
		seen[TipRecipient()] = true
	}
	if len(seen) < 2 {
		t.Fatalf("1,000 picks all landed on %v", seen)
	}
}

func TestChangingTheReturnedListChangesNothingInTheSDK(t *testing.T) {
	before := slices.Clone(TipRecipients()) // not shared with the SDK
	changed := TipRecipients()
	for index := range changed {
		changed[index] = "changed-by-the-caller"
	}
	if after := TipRecipients(); !slices.Equal(after, before) {
		t.Errorf("TipRecipients() = %v after the caller changed its copy, want %v", after, before)
	}
	for range 1000 {
		if picked := TipRecipient(); !slices.Contains(before, picked) {
			t.Fatalf("TipRecipient() = %q after the caller changed its copy, want one of %v", picked, before)
		}
	}
}
