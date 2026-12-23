package swqos

// The pre-send transaction check.
//
// SWQoS Premium entries do not simulate transactions and drop malformed ones
// without a reply, so the SDK refuses anything outside a closed table of wire
// formats before it is written to a stream:
//
//	Format  Recognised by                                                    Size limit
//	legacy  compact signature count, then a message whose first byte has     1232 bytes
//	        the top bit clear
//	v0      compact signature count, then the message version byte 0x80      1232 bytes
//	v1      leading version byte 0x81; signatures are a fixed-length tail    4096 bytes
//	        (SIMD-0385)
//
// Every transaction must also fit one entry stream. Signatures are counted
// against the message header and must not be all zero; they are not verified
// cryptographically.
//
// check_parse.go reads the bytes of each format.

const (
	signatureBytes       = 64
	addressBytes         = 32
	packetDataSize       = 1232
	v1MaxTransactionSize = 4096
	messageVersionPrefix = 0x80
	v1Prefix             = messageVersionPrefix | 1
	v1KnownConfigBits    = 0b1_1111
	v1PriorityFeeBits    = 0b11
)

// TransactionFormat is a Solana transaction wire format accepted by the
// pre-send check. The zero value means no format is known.
type TransactionFormat int

// The wire formats the check accepts.
const (
	// FormatLegacy is a legacy transaction.
	FormatLegacy TransactionFormat = iota + 1
	// FormatV0 is a version 0 transaction (address lookup tables).
	FormatV0
	// FormatV1 is a version 1 transaction (SIMD-0385).
	FormatV1
)

// String returns the lowercase name used in the shared check vectors.
func (f TransactionFormat) String() string {
	switch f {
	case FormatLegacy:
		return "legacy"
	case FormatV0:
		return "v0"
	case FormatV1:
		return "v1"
	default:
		return ""
	}
}

// MaxSize is the largest serialized transaction the format allows.
func (f TransactionFormat) MaxSize() int {
	if f == FormatV1 {
		return v1MaxTransactionSize
	}
	return packetDataSize
}

// CheckedTransaction is what the pre-send check read from an accepted
// transaction.
type CheckedTransaction struct {
	format           TransactionFormat
	size             int
	signatureCount   int
	firstSignature   [signatureBytes]byte
	recentBlockhash  [32]byte
	usesDurableNonce bool
}

// WireFormat is the transaction's wire format.
func (c CheckedTransaction) WireFormat() TransactionFormat { return c.format }

// Size is the serialized size in bytes.
func (c CheckedTransaction) Size() int { return c.size }

// SignatureCount is the number of signatures.
func (c CheckedTransaction) SignatureCount() int { return c.signatureCount }

// Signature is the first signature (the transaction id) in base58.
func (c CheckedTransaction) Signature() string { return base58Encode(c.firstSignature[:]) }

// RecentBlockhash is the recent blockhash (lifetime specifier) in base58. For
// a durable-nonce transaction this is the nonce value.
func (c CheckedTransaction) RecentBlockhash() string { return base58Encode(c.recentBlockhash[:]) }

// UsesDurableNonce reports whether the first instruction is the System
// Program's AdvanceNonceAccount, so the transaction's lifetime comes from a
// nonce account rather than its blockhash.
func (c CheckedTransaction) UsesDurableNonce() bool { return c.usesDurableNonce }

// CheckTransaction checks a signed transaction against the closed format
// table before it is sent. It returns what was read, or a *CheckError for the
// first problem found.
func CheckTransaction(transaction []byte) (CheckedTransaction, error) {
	entryLimit := maxStreamBytes
	if len(transaction) == 0 {
		return CheckedTransaction{}, &CheckError{Kind: CheckTruncated}
	}
	first := transaction[0]
	if len(transaction) > entryLimit {
		return CheckedTransaction{}, &CheckError{Kind: CheckTooLarge, Size: len(transaction), Limit: entryLimit}
	}
	var checked CheckedTransaction
	var err error
	switch {
	case first&messageVersionPrefix == 0:
		checked, err = parseSignatureFirst(transaction)
	case first == v1Prefix:
		checked, err = parseV1(transaction)
	default:
		return CheckedTransaction{}, &CheckError{Kind: CheckUnsupportedFormat, FirstByte: first}
	}
	if err != nil {
		return CheckedTransaction{}, err
	}
	limit := min(checked.format.MaxSize(), entryLimit)
	if checked.size > limit {
		return CheckedTransaction{}, &CheckError{Kind: CheckTooLarge, Format: checked.format, Size: checked.size, Limit: limit}
	}
	return checked, nil
}
