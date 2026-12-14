package swqos

import (
	"math/rand/v2"
	"slices"
)

// The tip values the SDK data holds. A tip is optional: add a System Program
// transfer of at least MinTipLamports to one of the TipRecipients in the same
// transaction before you sign it. The SDK does not build transactions.
const (
	// MinTipLamports is the smallest tip, in lamports, the provider's
	// documentation lists.
	MinTipLamports = minTipLamports
	// TipDataAsOf is the date the tip accounts and the minimum were last read
	// from the provider's documentation, YYYY-MM-DD. It is separate from
	// DataAsOf, which dates the entry addresses.
	TipDataAsOf = tipDataAsOf
)

// TipRecipients returns the accounts a tip can be sent to, as base58
// addresses. Each call returns a new slice, so changing it changes nothing in
// the SDK.
func TipRecipients() []string {
	return slices.Clone(tipRecipients[:])
}

// TipRecipient picks one of TipRecipients for a transaction. It is not the
// same one on every call, so tips spread across the accounts.
//
// The only goal is to spread writes over the accounts, so no cryptographic
// randomness is needed: it draws with math/rand/v2, whose top-level functions
// are seeded randomly, so the signature stays free of arguments and the
// package free of new dependencies. To choose one yourself, index
// TipRecipients.
func TipRecipient() string {
	return tipRecipients[rand.IntN(len(tipRecipients))]
}
