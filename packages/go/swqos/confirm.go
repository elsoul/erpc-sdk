package swqos

import (
	"context"
	"encoding/json"
	"time"

	erpc "github.com/elsoul/erpc-sdk/packages/go"
)

// expiryProofSlots is the most slots the status read that finds no
// transaction may follow the last read that found its blockhash valid, for
// the missing status to show that it never landed: MAX_RECENT_BLOCKHASHES (the
// roots a status cache keeps) minus MAX_PROCESSING_AGE (the blocks a
// blockhash stays valid), from solana-clock.
const expiryProofSlots = 150

// Defaults of ConfirmOptions.
const (
	defaultConfirmTimeout        = 90 * time.Second
	defaultConfirmPollInterval   = 400 * time.Millisecond
	defaultConfirmInitialTimeout = 5 * time.Second
)

// provesExpiry reports whether reads that found the blockhash valid at
// processed commitment in the bank at validAt, then expired in the finalized
// bank at finalizedAt, and then, searching transaction history, no status for
// the transaction in the bank at statusAt, show that it never landed and can
// no longer land. Each read can be answered by a different RPC node, so the
// banks must be in that order, and the status read at most expiryProofSlots
// after the valid read.
func provesExpiry(validAt, finalizedAt, statusAt uint64) bool {
	limit := validAt + expiryProofSlots
	if limit < validAt {
		limit = ^uint64(0)
	}
	return validAt <= finalizedAt && finalizedAt <= statusAt && statusAt <= limit
}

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

// ConfirmOptions are the options of Confirm. A field left at zero (or below)
// takes its default.
type ConfirmOptions struct {
	// Commitment is the level the landing must reach (default
	// CommitmentConfirmed).
	Commitment Commitment
	// Timeout is the total time to keep reading (default 90 seconds). An
	// expired blockhash can be proven only once the finalized bank is more than
	// 150 blocks past the blockhash's block, so a shorter timeout usually ends
	// in LandingTimedOut before expiry can be shown.
	Timeout time.Duration
	// PollInterval is the time between reads (default 400 milliseconds).
	PollInterval time.Duration
	// InitialTimeout is the time from the first read during which a blockhash
	// the RPC does not know is not taken as expired (default 5 seconds). The
	// RPC node can trail the node the blockhash was fetched from.
	InitialTimeout time.Duration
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

// bankStatus is what one status read found.
type bankStatus struct {
	seen bool
	// slot is the slot of the bank that had no status (not seen), or the slot
	// the transaction landed in (seen).
	slot       uint64
	commitment Commitment
	failure    json.RawMessage
}

// settle returns the landing a status reports once it has reached wanted; a
// status below wanted is kept in seenInSlot.
func settle(status bankStatus, wanted Commitment, seenInSlot **uint64) *Landing {
	if !status.seen {
		return nil
	}
	if status.commitment < wanted {
		slot := status.slot
		*seenInSlot = &slot
		return nil
	}
	if status.failure == nil {
		return &Landing{Kind: LandingLanded, Slot: status.slot, Commitment: status.commitment}
	}
	return &Landing{Kind: LandingFailed, Slot: status.slot, Commitment: status.commitment, Error: status.failure}
}

// Confirm reads whether a transaction sent through SWQoS Premium landed, until
// it lands, fails, its blockhash expires, or options.Timeout passes. Pass
// client.Solana of the root erpc package as solana.
//
// Only reads (getSignatureStatuses, isBlockhashValid) are made; the
// transaction is never sent again. An RPC error ends the read with a
// *ConfirmError (ConfirmRPC); a canceled or expired ctx ends it with the
// context's error. The blockhash is read only for a transaction that does not
// use a durable nonce, only once options.InitialTimeout has passed, and only
// while the transaction has not been seen. It counts as expired only after a
// read at processed commitment found it valid, a later read found it expired
// in the finalized bank, and the status read that follows, searching
// transaction history (searchTransactionHistory: true), found no status, from
// banks in that order with the status read at most 150 slots after the last
// valid read (LandingBlockhashExpired). This assumes the RPC node has caught
// up with the cluster's finalized chain. That status read needs an RPC that
// keeps transaction history; one that does not answers it with an error, which
// ends the read. A status it finds is reported like any other.
func Confirm(ctx context.Context, solana *erpc.SolanaClient, receipt *Receipt, options ConfirmOptions) (Landing, error) {
	return ConfirmQuery(ctx, solana, receipt.LandingQuery(), options)
}

// ConfirmQuery is Confirm for a transaction that is not a Receipt, such as one
// sent by other means: the query comes from CheckedTransaction.LandingQuery or
// is filled in by hand.
func ConfirmQuery(ctx context.Context, solana *erpc.SolanaClient, query LandingQuery, options ConfirmOptions) (Landing, error) {
	if options.Commitment == 0 {
		options.Commitment = CommitmentConfirmed
	}
	if options.Commitment.String() == "" {
		return Landing{}, &ConfirmError{Kind: ConfirmInvalidOption, Option: "Commitment"}
	}
	if options.Timeout <= 0 {
		options.Timeout = defaultConfirmTimeout
	}
	if options.PollInterval <= 0 {
		options.PollInterval = defaultConfirmPollInterval
	}
	if options.InitialTimeout <= 0 {
		options.InitialTimeout = defaultConfirmInitialTimeout
	}
	reader := landingReader{ctx: ctx, rpc: solana.RPC.RPCNamespace}
	started := time.Now()
	deadline := started.Add(options.Timeout)
	var seenInSlot *uint64
	var validAt *uint64
	for {
		status, err := reader.status(query.Signature, false)
		if err != nil {
			return Landing{}, err
		}
		if landing := settle(status, options.Commitment, &seenInSlot); landing != nil {
			return *landing, nil
		}
		if seenInSlot == nil && !query.UsesDurableNonce && time.Since(started) >= options.InitialTimeout {
			valid, readAt, err := reader.blockhashValid(query.RecentBlockhash, CommitmentProcessed)
			if err != nil {
				return Landing{}, err
			}
			if valid {
				validAt = &readAt
			} else if validAt != nil {
				finalizedValid, finalizedAt, err := reader.blockhashValid(query.RecentBlockhash, CommitmentFinalized)
				if err != nil {
					return Landing{}, err
				}
				// Only a status read that can complete the proof is made.
				if !finalizedValid && provesExpiry(*validAt, finalizedAt, finalizedAt) {
					// It may have landed just before the blockhash expired, or
					// have left the RPC's recent status cache.
					status, err := reader.status(query.Signature, true)
					if err != nil {
						return Landing{}, err
					}
					if !status.seen && provesExpiry(*validAt, finalizedAt, status.slot) {
						return Landing{Kind: LandingBlockhashExpired}, nil
					}
					if landing := settle(status, options.Commitment, &seenInSlot); landing != nil {
						return *landing, nil
					}
				}
			}
		}
		next := time.Now().Add(options.PollInterval)
		if !next.Before(deadline) {
			return Landing{Kind: LandingTimedOut, SeenInSlot: seenInSlot}, nil
		}
		wait := time.NewTimer(time.Until(next))
		select {
		case <-wait.C:
		case <-ctx.Done():
			wait.Stop()
			return Landing{}, ctx.Err()
		}
	}
}

// landingReader makes the two reads of a landing through the root package's
// Solana RPC namespace.
type landingReader struct {
	ctx context.Context
	rpc *erpc.RPCNamespace
}

// failure is the error of a failed read: the context's own when it has ended.
func (r landingReader) failure(err error) error {
	if r.ctx.Err() != nil {
		return r.ctx.Err()
	}
	return &ConfirmError{Kind: ConfirmRPC, Cause: err}
}

// status reads the status of signature, searching transaction history when
// history is set.
func (r landingReader) status(signature string, history bool) (bankStatus, error) {
	const method = "getSignatureStatuses"
	unexpected := &ConfirmError{Kind: ConfirmUnexpectedResponse, Method: method}
	var result json.RawMessage
	params := []any{[]string{signature}, map[string]any{"searchTransactionHistory": history}}
	if err := r.rpc.Request(r.ctx, method, params, &result); err != nil {
		return bankStatus{}, r.failure(err)
	}
	var read struct {
		Context *struct {
			Slot json.RawMessage `json:"slot"`
		} `json:"context"`
		Value []json.RawMessage `json:"value"`
	}
	if json.Unmarshal(result, &read) != nil || len(read.Value) == 0 {
		return bankStatus{}, unexpected
	}
	if isJSONNull(read.Value[0]) {
		if read.Context == nil {
			return bankStatus{}, unexpected
		}
		slot, ok := parseSlot(read.Context.Slot)
		if !ok {
			return bankStatus{}, unexpected
		}
		return bankStatus{slot: slot}, nil
	}
	var found struct {
		Slot               json.RawMessage `json:"slot"`
		ConfirmationStatus json.RawMessage `json:"confirmationStatus"`
		Err                json.RawMessage `json:"err"`
	}
	if json.Unmarshal(read.Value[0], &found) != nil {
		return bankStatus{}, unexpected
	}
	slot, slotOK := parseSlot(found.Slot)
	var level string
	if json.Unmarshal(found.ConfirmationStatus, &level) != nil || !slotOK {
		return bankStatus{}, unexpected
	}
	commitment, ok := parseCommitment(level)
	if !ok {
		return bankStatus{}, unexpected
	}
	status := bankStatus{seen: true, slot: slot, commitment: commitment}
	if len(found.Err) != 0 && !isJSONNull(found.Err) {
		status.failure = found.Err
	}
	return status, nil
}

// blockhashValid reads whether blockhash is valid in the bank at commitment,
// and the slot of that bank.
func (r landingReader) blockhashValid(blockhash string, commitment Commitment) (bool, uint64, error) {
	const method = "isBlockhashValid"
	var result struct {
		Context *struct {
			Slot *uint64 `json:"slot"`
		} `json:"context"`
		Value *bool `json:"value"`
	}
	params := []any{blockhash, map[string]any{"commitment": commitment.String()}}
	if err := r.rpc.Request(r.ctx, method, params, &result); err != nil {
		return false, 0, r.failure(err)
	}
	if result.Context == nil || result.Context.Slot == nil || result.Value == nil {
		return false, 0, &ConfirmError{Kind: ConfirmUnexpectedResponse, Method: method}
	}
	return *result.Value, *result.Context.Slot, nil
}

func isJSONNull(raw json.RawMessage) bool { return string(raw) == "null" }

// parseSlot reads a slot, which must be a JSON non-negative integer.
func parseSlot(raw json.RawMessage) (uint64, bool) {
	var slot uint64
	return slot, len(raw) != 0 && json.Unmarshal(raw, &slot) == nil
}
