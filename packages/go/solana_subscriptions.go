package erpc

// The Solana subscriptions with a name of their own, and what they give to Next.

import (
	"context"
	"encoding/json"
)

// SolanaSlotNotification is a notification of SlotSubscribe.
type SolanaSlotNotification struct {
	Slot   uint64 `json:"slot"`
	Parent uint64 `json:"parent"`
	Root   uint64 `json:"root"`
}

// SolanaTransactionLogs is the value of a notification of LogsSubscribe. Err is nil if
// the transaction succeeded.
type SolanaTransactionLogs struct {
	Signature string   `json:"signature"`
	Err       any      `json:"err"`
	Logs      []string `json:"logs"`
}

// SolanaSignatureResult is the value of a notification of SignatureSubscribe.
type SolanaSignatureResult struct {
	// Received is true if the node only reports that it has the transaction, which the
	// option enableReceivedNotification asks for. The result comes later.
	Received bool
	// Err is nil if the transaction succeeded.
	Err any
}

// UnmarshalJSON reads "receivedSignature" or {"err": ...}.
func (r *SolanaSignatureResult) UnmarshalJSON(data []byte) error {
	*r = SolanaSignatureResult{Received: string(data) == `"receivedSignature"`}
	if r.Received {
		return nil
	}
	var result struct {
		Err json.RawMessage `json:"err"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return err
	}
	return json.Unmarshal(result.Err, &r.Err) // Fails without an err.
}

// SolanaAccount is an account. The option encoding decides what Data is: with "base64" it
// is a list of the text and "base64".
type SolanaAccount struct {
	Lamports   uint64          `json:"lamports"`
	Owner      string          `json:"owner"`
	Data       json.RawMessage `json:"data"`
	Executable bool            `json:"executable"`
	RentEpoch  uint64          `json:"rentEpoch"`
	Space      uint64          `json:"space"`
}

// SolanaKeyedAccount is the value of a notification of ProgramSubscribe.
type SolanaKeyedAccount struct {
	Pubkey  string        `json:"pubkey"`
	Account SolanaAccount `json:"account"`
}

// SlotSubscribe subscribes to the slots that the node processes. Each notification is a
// SolanaSlotNotification.
func (c *SolanaSubscriptions) SlotSubscribe(ctx context.Context) (*Subscription, error) {
	return c.RawSubscribe(ctx, "slotSubscribe", []any{}, "slotUnsubscribe")
}

// RootSubscribe subscribes to the root slots of the node. Each notification is a uint64.
func (c *SolanaSubscriptions) RootSubscribe(ctx context.Context) (*Subscription, error) {
	return c.RawSubscribe(ctx, "rootSubscribe", []any{}, "rootUnsubscribe")
}

// LogsSubscribe subscribes to the logs of transactions. The filter is "all",
// "allWithVotes", or map[string]any{"mentions": []string{address}} for the transactions
// that mention one address. An option is map[string]any{"commitment": "confirmed"}. Each
// notification is a SolanaContextResult[SolanaTransactionLogs].
func (c *SolanaSubscriptions) LogsSubscribe(ctx context.Context, filter any, options ...any) (*Subscription, error) {
	return c.RawSubscribe(ctx, "logsSubscribe", append([]any{filter}, options...), "logsUnsubscribe")
}

// SignatureSubscribe waits for the result of one transaction. Each notification is a
// SolanaContextResult[SolanaSignatureResult]. The subscription ends with the result, and
// Unsubscribe then sends nothing.
func (c *SolanaSubscriptions) SignatureSubscribe(ctx context.Context, signature string, options ...any) (*Subscription, error) {
	return c.transport.subscribe(ctx, "signatureSubscribe", append([]any{signature}, options...), "signatureUnsubscribe", isSignatureResult)
}

// ProgramSubscribe subscribes to the accounts that a program owns. The options of the node are
// one map, such as map[string]any{"commitment": "confirmed", "encoding": "base64", "filters":
// []any{map[string]any{"dataSize": 165}}}. Each notification is a
// SolanaContextResult[SolanaKeyedAccount] for an account that changed.
func (c *SolanaSubscriptions) ProgramSubscribe(ctx context.Context, program string, options ...any) (*Subscription, error) {
	return c.RawSubscribe(ctx, "programSubscribe", append([]any{program}, options...), "programUnsubscribe")
}

// isSignatureResult tells whether a notification has the result of a transaction, which
// is the last one.
func isSignatureResult(notification json.RawMessage) bool {
	var result SolanaContextResult[struct {
		Err json.RawMessage `json:"err"`
	}]
	return json.Unmarshal(notification, &result) == nil && result.Value.Err != nil
}
