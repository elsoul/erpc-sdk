package swqos

// Errors of the check before a send.

import "fmt"

// CheckKind names a pre-send check failure. Its String is the name used in
// the shared check vectors.
type CheckKind int

// The check failures, in the order the Rust SDK lists them.
const (
	// CheckTruncated means the bytes end before the transaction does.
	CheckTruncated CheckKind = iota + 1
	// CheckTrailingBytes means bytes follow the end of the transaction.
	CheckTrailingBytes
	// CheckTooLarge means the transaction is larger than its format or the
	// entry stream allows.
	CheckTooLarge
	// CheckSignatureCountMismatch means the number of signatures differs from
	// what the message header requires.
	CheckSignatureCountMismatch
	// CheckEmptySignature means a signature is all zero.
	CheckEmptySignature
	// CheckUnsupportedFormat means the version byte is outside the closed
	// format table.
	CheckUnsupportedFormat
	// CheckMalformed means the structure is invalid.
	CheckMalformed
)

var checkKindNames = map[CheckKind]string{
	CheckTruncated:              "truncated",
	CheckTrailingBytes:          "trailing_bytes",
	CheckTooLarge:               "too_large",
	CheckSignatureCountMismatch: "signature_count_mismatch",
	CheckEmptySignature:         "empty_signature",
	CheckUnsupportedFormat:      "unsupported_format",
	CheckMalformed:              "malformed",
}

// String returns the kind's name in the shared check vectors.
func (k CheckKind) String() string { return checkKindNames[k] }

// CheckError is a pre-send check failure. Nothing was sent. Which fields are
// set depends on Kind.
type CheckError struct {
	Kind CheckKind
	// Format is the transaction format once known, else the zero value.
	Format TransactionFormat
	// Extra is the number of bytes after the transaction (CheckTrailingBytes).
	Extra int
	// Size and Limit are the transaction size and the limit it exceeds, in
	// bytes (CheckTooLarge). Format is set when the format limit applied.
	Size, Limit int
	// Required and Present are the signature counts the header requires and the
	// transaction carries (CheckSignatureCountMismatch).
	Required, Present int
	// Index is the position of the all-zero signature (CheckEmptySignature).
	Index int
	// FirstByte is the byte that selected the format (CheckUnsupportedFormat).
	FirstByte byte
	// Reason says what is wrong (CheckMalformed).
	Reason string
}

func (e *CheckError) formatSuffix() string {
	if e.Format == 0 {
		return ""
	}
	return " (" + e.Format.String() + ")"
}

// Error returns the failure and what to do next.
func (e *CheckError) Error() string {
	var message string
	switch e.Kind {
	case CheckTruncated:
		message = "the transaction bytes end early" + e.formatSuffix()
	case CheckTrailingBytes:
		message = fmt.Sprintf("%d bytes follow the end of the transaction%s", e.Extra, e.formatSuffix())
	case CheckTooLarge:
		message = fmt.Sprintf("the transaction is %d bytes, %d over the %d-byte limit%s",
			e.Size, e.Size-e.Limit, e.Limit, e.formatSuffix())
	case CheckSignatureCountMismatch:
		message = fmt.Sprintf("the message requires %d signatures but %d are present", e.Required, e.Present)
	case CheckEmptySignature:
		message = fmt.Sprintf("signature %d is all zero", e.Index)
	case CheckUnsupportedFormat:
		message = fmt.Sprintf("version byte 0x%02x is not a supported transaction format", e.FirstByte)
	case CheckMalformed:
		message = "the transaction is malformed: " + e.Reason + e.formatSuffix()
	default:
		message = "the transaction check failed"
	}
	return withNextStep(message, e.NextStep())
}

// NextStep is one sentence on what to do next.
func (e *CheckError) NextStep() string {
	switch e.Kind {
	case CheckTruncated, CheckTrailingBytes, CheckMalformed:
		return "Pass exactly the serialized signed transaction bytes (decode base64 or base58 first)."
	case CheckTooLarge:
		return "Shrink the transaction below the limit: fewer instructions or accounts, or a v0 lookup table."
	case CheckSignatureCountMismatch, CheckEmptySignature:
		return "Sign the transaction with every required signer before sending."
	case CheckUnsupportedFormat:
		return "Serialize the transaction as legacy, v0, or v1."
	default:
		return "Report this as an SDK bug with the message."
	}
}
