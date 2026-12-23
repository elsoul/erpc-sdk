package swqos

// What a landing read is asked, and what it can find.

import "encoding/json"

// Commitment is the level a landing must reach. The zero value is
// CommitmentConfirmed in ConfirmOptions.
type Commitment int

// The commitment levels, lowest first.
const (
	// CommitmentProcessed means processed by the node the RPC reads from.
	CommitmentProcessed Commitment = iota + 1
	// CommitmentConfirmed means voted on by a supermajority.
	CommitmentConfirmed
	// CommitmentFinalized means rooted.
	CommitmentFinalized
)

// String returns the commitment as the RPC spells it.
func (c Commitment) String() string {
	switch c {
	case CommitmentProcessed:
		return "processed"
	case CommitmentConfirmed:
		return "confirmed"
	case CommitmentFinalized:
		return "finalized"
	}
	return ""
}

func parseCommitment(value string) (Commitment, bool) {
	for _, commitment := range []Commitment{CommitmentProcessed, CommitmentConfirmed, CommitmentFinalized} {
		if commitment.String() == value {
			return commitment, true
		}
	}
	return 0, false
}

// LandingKind names what a landing read found.
type LandingKind int

// What a landing read can find.
const (
	// LandingLanded means the transaction landed and succeeded.
	LandingLanded LandingKind = iota + 1
	// LandingFailed means the transaction landed and failed; its fee was
	// charged.
	LandingFailed
	// LandingBlockhashExpired means its blockhash expired and it never landed;
	// it can no longer land.
	//
	// It is reported only when this read never saw the transaction and, in this
	// order: a read at processed commitment found the blockhash valid, a later
	// read found it expired in the finalized bank, and the status read that
	// follows, searching transaction history, found no status. The finalized
	// bank is never abandoned and every later block is built on it, so a
	// blockhash expired there stays expired, and a landing before it is in the
	// transaction history or the RPC's recent status cache. Each read can be
	// answered by a different RPC node, so the banks must be no older than the
	// read before, and the status read at most 150 slots after the last valid
	// read. Until then the read goes on, and it ends in LandingTimedOut if time
	// runs out first, as it does when the blockhash is already expired when the
	// read starts.
	//
	// This assumes the RPC node has caught up with the cluster's finalized
	// chain.
	//
	// It is never reported for a durable-nonce transaction, which can land
	// until its nonce advances; reading one ends in LandingTimedOut instead.
	LandingBlockhashExpired
	// LandingTimedOut means time ran out before any of the above.
	LandingTimedOut
)

var landingKindNames = map[LandingKind]string{
	LandingLanded:           "landed",
	LandingFailed:           "failed",
	LandingBlockhashExpired: "blockhash_expired",
	LandingTimedOut:         "timed_out",
}

// String returns the kind's name.
func (k LandingKind) String() string { return landingKindNames[k] }

// Landing is what a landing read found. Which fields are set depends on Kind.
type Landing struct {
	Kind LandingKind
	// Slot is the slot the transaction landed in (LandingLanded,
	// LandingFailed).
	Slot uint64
	// Commitment is the commitment the landing has reached (LandingLanded,
	// LandingFailed).
	Commitment Commitment
	// Error is the transaction error as the RPC returned it, as JSON
	// (LandingFailed).
	Error json.RawMessage
	// SeenInSlot is the slot the transaction was seen in below the requested
	// commitment, if it was (LandingTimedOut).
	SeenInSlot *uint64
}

// LandingQuery is the signature and blockhash a landing read needs.
type LandingQuery struct {
	// Signature is the first signature in base58.
	Signature string
	// RecentBlockhash is the recent blockhash in base58.
	RecentBlockhash string
	// UsesDurableNonce tells whether the transaction uses a durable nonce
	// (CheckedTransaction.UsesDurableNonce); its blockhash field is then the
	// nonce value and is not read for expiry.
	UsesDurableNonce bool
}

// LandingQuery returns what a landing read needs of the transaction.
func (c CheckedTransaction) LandingQuery() LandingQuery {
	return LandingQuery{
		Signature:        c.Signature(),
		RecentBlockhash:  c.RecentBlockhash(),
		UsesDurableNonce: c.UsesDurableNonce(),
	}
}

// LandingQuery returns what a landing read needs of the transaction Send
// handed to QUIC.
func (r *Receipt) LandingQuery() LandingQuery { return r.transaction.LandingQuery() }
