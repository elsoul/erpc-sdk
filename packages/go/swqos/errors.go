package swqos

import (
	"fmt"
	"strings"
	"time"
)

// Errors, one type per stage: configuration (*ConfigError), check
// (*CheckError), connect (*ConnectError), send (*SendError) and landing read
// (*ConfirmError). Separate them with errors.As. Every one names the next
// thing to do (NextStep), and none carries the identity's secret key, or the
// file path or variable name an identity was read from.

// peerTextMaxChars is the most characters of entry-supplied text an error
// carries.
const peerTextMaxChars = 256

// peerText returns entry-supplied text as an error carries it: every
// character outside printable ASCII (U+0020 to U+007E) escaped, cut to at
// most 256 characters (then "...").
func peerText(text string) string {
	var out strings.Builder
	count := 0
	for _, character := range text {
		printable := character >= ' ' && character <= '~'
		piece := string(character)
		if !printable {
			piece = escapeCharacter(character)
		}
		if count+len(piece) > peerTextMaxChars {
			out.WriteString("...")
			break
		}
		out.WriteString(piece)
		count += len(piece)
	}
	return out.String()
}

// escapeCharacter escapes one character the way Rust's char::escape_default
// does: \t, \r, \n, or \u{hex}.
func escapeCharacter(character rune) string {
	switch character {
	case '\t':
		return `\t`
	case '\r':
		return `\r`
	case '\n':
		return `\n`
	}
	return fmt.Sprintf(`\u{%x}`, character)
}

// withNextStep renders an error message followed by its next step.
func withNextStep(message, nextStep string) string {
	return message + ". " + nextStep
}

// ConfigKind names a configuration failure.
type ConfigKind int

// The configuration failures, in the order the Rust SDK lists them.
const (
	// ConfigIdentityEnvMissing means the identity environment variable is not
	// set.
	ConfigIdentityEnvMissing ConfigKind = iota + 1
	// ConfigIdentityFormat means the identity is not a 64-number Solana
	// keypair.
	ConfigIdentityFormat
	// ConfigIdentityMismatch means the public half of the keypair does not
	// match its seed.
	ConfigIdentityMismatch
	// ConfigIdentityFile means the identity file could not be read.
	ConfigIdentityFile
	// ConfigMissingIdentity means Connect was called without an identity.
	ConfigMissingIdentity
	// ConfigNoRegions means no region was selected.
	ConfigNoRegions
	// ConfigDuplicateRegion means a region was listed twice.
	ConfigDuplicateRegion
	// ConfigInvalidNearest means Nearest was 0 or more than the number of
	// candidate regions.
	ConfigInvalidNearest
	// ConfigInvalidAddress means the data address of a region could not be
	// parsed.
	ConfigInvalidAddress
	// ConfigTransport means the QUIC or TLS configuration could not be built.
	ConfigTransport
	// ConfigInvalidOption means an option of Config has a value the SDK does
	// not accept, or two options contradict each other. The TypeScript and
	// Python SDKs have the same kind (invalid_option); the Rust builder cannot
	// express these values.
	ConfigInvalidOption
)

var configKindNames = map[ConfigKind]string{
	ConfigIdentityEnvMissing: "identity_env_missing",
	ConfigIdentityFormat:     "identity_format",
	ConfigIdentityMismatch:   "identity_mismatch",
	ConfigIdentityFile:       "identity_file",
	ConfigMissingIdentity:    "missing_identity",
	ConfigNoRegions:          "no_regions",
	ConfigDuplicateRegion:    "duplicate_region",
	ConfigInvalidNearest:     "invalid_nearest",
	ConfigInvalidAddress:     "invalid_address",
	ConfigTransport:          "transport",
	ConfigInvalidOption:      "invalid_option",
}

// String returns the kind's name.
func (k ConfigKind) String() string { return configKindNames[k] }

// ConfigError is a configuration failure. Which fields are set depends on
// Kind.
type ConfigError struct {
	Kind ConfigKind
	// Origin describes where the identity came from, as fixed text naming the
	// function or Config field the caller used, never its value, file path, or
	// variable name (ConfigIdentityEnvMissing, ConfigIdentityFormat,
	// ConfigIdentityMismatch, ConfigIdentityFile).
	Origin string
	// Problem says what is wrong with the identity's shape
	// (ConfigIdentityFormat) or with the option (ConfigInvalidOption).
	Problem string
	// Option names the Config field or fields at fault, as written in Config
	// and joined with " and " (ConfigInvalidOption).
	Option string
	// Reason says why the identity file could not be read, without its path
	// (ConfigIdentityFile).
	Reason string
	// Region is the repeated region (ConfigDuplicateRegion), the region whose
	// address is invalid (ConfigInvalidAddress), or the region the data does
	// not know (ConfigInvalidOption).
	Region Region
	// Requested and Available are the Nearest count asked for and the number of
	// candidate regions (ConfigInvalidNearest).
	Requested, Available int
	// Address is the address text that could not be parsed
	// (ConfigInvalidAddress).
	Address string
	// Detail is the library message (ConfigTransport).
	Detail string
}

// origin returns where the identity came from as the caller wrote it, or
// fallback when the error does not say.
func (e *ConfigError) origin(fallback string) string {
	if e.Origin == "" {
		return fallback
	}
	return e.Origin
}

// Error returns the failure and what to do next.
func (e *ConfigError) Error() string {
	var message string
	switch e.Kind {
	case ConfigIdentityEnvMissing:
		message = e.origin("the identity environment variable") + " is not set"
	case ConfigIdentityFormat:
		message = fmt.Sprintf("the identity from %s is not a Solana keypair: %s", e.Origin, e.Problem)
	case ConfigIdentityMismatch:
		message = fmt.Sprintf("the identity from %s has a public key that does not match its seed", e.Origin)
	case ConfigIdentityFile:
		message = fmt.Sprintf("%s could not be read (%s)", e.origin("the identity file"), e.Reason)
	case ConfigMissingIdentity:
		message = "no identity was configured"
	case ConfigNoRegions:
		message = "no region was selected"
	case ConfigDuplicateRegion:
		message = fmt.Sprintf("region %s is listed more than once", e.Region)
	case ConfigInvalidNearest:
		message = fmt.Sprintf("Nearest(%d) needs between 1 and %d candidate regions", e.Requested, e.Available)
	case ConfigInvalidAddress:
		message = fmt.Sprintf("the address %s for region %s is not a socket address", e.Address, e.Region)
	case ConfigTransport:
		message = "the QUIC client could not be configured: " + e.Detail
	case ConfigInvalidOption:
		message = fmt.Sprintf("the option %s is not valid: %s", e.Option, e.Problem)
	default:
		message = "invalid configuration"
	}
	return withNextStep(message, e.NextStep())
}

// NextStep is one sentence on what to do next.
func (e *ConfigError) NextStep() string {
	switch e.Kind {
	case ConfigIdentityEnvMissing:
		return "Set the variable to the identity keypair JSON (64 numbers), or pass the identity in `Config.Identity`."
	case ConfigIdentityFormat:
		return "Provide the identity as a Solana keypair JSON array of 64 numbers (seed then public key)."
	case ConfigIdentityMismatch:
		return "Use the keypair file exactly as `solana-keygen` wrote it; the last 32 numbers must be the public key of the first 32."
	case ConfigIdentityFile:
		return "Check the path and its read permission; Go does not expand `~`."
	case ConfigMissingIdentity:
		return "Set `Config.Identity`, `Config.IdentityFile`, or `Config.IdentityEnv` before `Connect`."
	case ConfigNoRegions:
		return "Name regions with `Config.Regions` or let the SDK pick with `Config.Nearest`."
	case ConfigDuplicateRegion:
		return "List each region once."
	case ConfigInvalidNearest:
		return "Pass a count between 1 and the number of candidate regions."
	case ConfigInvalidAddress:
		return "Pass the entry address in `Config.Endpoints`."
	case ConfigTransport:
		return "Report this as an SDK bug with the message."
	case ConfigInvalidOption:
		return "Fix the option the message names."
	default:
		return "Report this as an SDK bug with the message."
	}
}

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

// ConnectKind names a connection failure.
type ConnectKind int

// The connection failures, in the order the Rust SDK lists them.
const (
	// ConnectNotAllowlisted means the entry closed the connection because the
	// identity is not registered.
	ConnectNotAllowlisted ConnectKind = iota + 1
	// ConnectRejected means the entry closed the connection for another reason.
	ConnectRejected
	// ConnectAlpnMismatch means the entry does not speak the expected
	// application protocol.
	ConnectAlpnMismatch
	// ConnectTimeout means the entry did not confirm the handshake in time.
	ConnectTimeout
	// ConnectUnreachable means the entry could not be reached.
	ConnectUnreachable
	// ConnectBudgetExhausted means the per-identity connection budget is used
	// up.
	ConnectBudgetExhausted
	// ConnectServerAuthenticationFailed means this client's TLS checks refused
	// the entry: its handshake signature does not match the certificate it
	// presented, or the certificate could not be read.
	ConnectServerAuthenticationFailed
	// ConnectReopenCancelled means a re-open of the region was dropped before
	// its handshake finished.
	ConnectReopenCancelled
)

var connectKindNames = map[ConnectKind]string{
	ConnectNotAllowlisted:             "not_allowlisted",
	ConnectRejected:                   "rejected",
	ConnectAlpnMismatch:               "alpn_mismatch",
	ConnectTimeout:                    "timeout",
	ConnectUnreachable:                "unreachable",
	ConnectBudgetExhausted:            "connect_budget_exhausted",
	ConnectServerAuthenticationFailed: "server_authentication_failed",
	ConnectReopenCancelled:            "reopen_cancelled",
}

// String returns the kind's name.
func (k ConnectKind) String() string { return connectKindNames[k] }

// ConnectError is a connection failure. Which fields are set depends on Kind.
type ConnectError struct {
	Kind ConnectKind
	// Region is the entry's region. It is empty for ConnectBudgetExhausted.
	Region Region
	// Identity is the identity public key (ConnectNotAllowlisted).
	Identity string
	// Reason is the entry's text, escaped and cut to 256 characters
	// (ConnectNotAllowlisted, ConnectRejected, ConnectServerAuthenticationFailed).
	Reason string
	// Code is the QUIC error code, 0x100 plus the alert for TLS alerts
	// (ConnectRejected).
	Code uint64
	// After is the time waited (ConnectTimeout).
	After time.Duration
	// Detail is the library message (ConnectUnreachable).
	Detail string
	// RetryAfter is the time until the oldest counted connection leaves the
	// window (ConnectBudgetExhausted).
	RetryAfter time.Duration
}

// message is the SDK's sentence for the failure, without the next step and
// without the entry's own text for ConnectNotAllowlisted.
func (e *ConnectError) message() string {
	switch e.Kind {
	case ConnectNotAllowlisted:
		return fmt.Sprintf("region %s rejected identity %s: this public key is not registered for SWQoS Premium in that region", e.Region, e.Identity)
	case ConnectRejected:
		return fmt.Sprintf("region %s closed the connection (code %#x): %s", e.Region, e.Code, e.Reason)
	case ConnectAlpnMismatch:
		return fmt.Sprintf("region %s does not accept the application protocol", e.Region)
	case ConnectTimeout:
		return fmt.Sprintf("region %s did not confirm the handshake within %s", e.Region, e.After)
	case ConnectUnreachable:
		return fmt.Sprintf("region %s could not be reached: %s", e.Region, e.Detail)
	case ConnectBudgetExhausted:
		return fmt.Sprintf("the connection budget for this identity is used up; retry after %s", e.RetryAfter)
	case ConnectServerAuthenticationFailed:
		return fmt.Sprintf("region %s failed this client's TLS checks: %s", e.Region, e.Reason)
	case ConnectReopenCancelled:
		return fmt.Sprintf("the re-open of region %s was dropped before its handshake finished", e.Region)
	default:
		return "the connection failed"
	}
}

// entryDetail is what the entry said, as the last part of Error: the text
// for ConnectNotAllowlisted, and nothing for the others (their messages
// already carry theirs).
func (e *ConnectError) entryDetail() string {
	if e.Kind == ConnectNotAllowlisted {
		return " Detail from the entry: " + e.Reason
	}
	return ""
}

// messageWithDetail is the SDK's sentence with the entry's own text kept,
// without the next step.
func (e *ConnectError) messageWithDetail() string {
	if detail := e.entryDetail(); detail != "" {
		return e.message() + "." + detail
	}
	return e.message()
}

// Error returns the SDK's sentence, what to do next, and for
// ConnectNotAllowlisted the entry's own text last.
func (e *ConnectError) Error() string {
	return withNextStep(e.message(), e.NextStep()) + e.entryDetail()
}

// NextStep is one sentence on what to do next.
func (e *ConnectError) NextStep() string {
	switch e.Kind {
	case ConnectNotAllowlisted:
		return "Register this identity's public key for the region at https://dashboard.erpc.global/en/user/swqos; registration takes about 30 seconds to reach the entries."
	case ConnectRejected:
		return "Read the reason; if it persists, try another region and report the code."
	case ConnectAlpnMismatch:
		return "Check that the address is an SWQoS Premium QUIC entry, not another service."
	case ConnectTimeout, ConnectUnreachable:
		return "Check UDP egress to the entry, then try again or pick another region."
	case ConnectBudgetExhausted:
		return "Wait for `RetryAfter`; other processes using the same identity count against the same limit."
	case ConnectServerAuthenticationFailed:
		return "Do not send through this address: whoever answered could not prove it holds the key it presented. Check the address and the network path."
	case ConnectReopenCancelled:
		return "Let a send run for at least the connect timeout; the region is tried again one second after the dropped re-open."
	default:
		return "Report this as an SDK bug with the message."
	}
}

// SendKind names a send failure.
type SendKind int

// The send failures, in the order the Rust SDK lists them.
const (
	// SendConnectionLost means the connection was lost. HandedOff tells whether
	// every byte had been handed to QUIC before it was lost.
	SendConnectionLost SendKind = iota + 1
	// SendStreamStopped means the entry stopped the stream.
	SendStreamStopped
	// SendTimeout means no stream could be opened in time, as when the entry's
	// concurrent stream limit was full.
	SendTimeout
)

var sendKindNames = map[SendKind]string{
	SendConnectionLost: "connection_lost",
	SendStreamStopped:  "stream_stopped",
	SendTimeout:        "timeout",
}

// String returns the kind's name.
func (k SendKind) String() string { return sendKindNames[k] }

// SendError is a failure to hand a transaction to QUIC, or a refusal by the
// entry. Which fields are set depends on Kind.
type SendError struct {
	Kind   SendKind
	Region Region
	// HandedOff tells whether every byte was handed to QUIC first
	// (SendConnectionLost).
	HandedOff bool
	// Detail is the library message (SendConnectionLost).
	Detail string
	// Code is the stop code (SendStreamStopped).
	Code uint64
	// After is the time waited (SendTimeout).
	After time.Duration
}

// Error returns the failure and what to do next.
func (e *SendError) Error() string {
	var message string
	switch e.Kind {
	case SendConnectionLost:
		message = fmt.Sprintf("the connection to region %s was lost (%s)", e.Region, e.Detail)
	case SendStreamStopped:
		message = fmt.Sprintf("region %s stopped the stream with code %d", e.Region, e.Code)
	case SendTimeout:
		message = fmt.Sprintf("region %s had no free stream within %s", e.Region, e.After)
	default:
		message = "the send failed"
	}
	return withNextStep(message, e.NextStep())
}

// NextStep is one sentence on what to do next.
func (e *SendError) NextStep() string {
	switch {
	case e.Kind == SendTimeout, e.Kind == SendConnectionLost && !e.HandedOff:
		return "Nothing was handed off; sending the same bytes again is safe (the signature lands at most once)."
	case e.Kind == SendConnectionLost, e.Kind == SendStreamStopped:
		return "The bytes may have arrived; read the landing status before sending them again."
	default:
		return "Report this as an SDK bug with the message."
	}
}

// ConfirmKind names a failure to read the landing status.
type ConfirmKind int

// The landing-read failures, in the order the Rust SDK lists them, then the
// one only the Go SDK has.
const (
	// ConfirmRPC means the RPC request failed. Cause is the error the root
	// erpc package returned.
	ConfirmRPC ConfirmKind = iota + 1
	// ConfirmUnexpectedResponse means the RPC returned a shape the SDK does not
	// understand.
	ConfirmUnexpectedResponse
	// ConfirmInvalidOption means ConfirmOptions has a value the SDK does not
	// accept. This kind is only in the Go SDK; the Rust, TypeScript and
	// Python SDKs have no such kind.
	ConfirmInvalidOption
)

var confirmKindNames = map[ConfirmKind]string{
	ConfirmRPC:                "rpc",
	ConfirmUnexpectedResponse: "unexpected_response",
	ConfirmInvalidOption:      "invalid_option",
}

// String returns the kind's name.
func (k ConfirmKind) String() string { return confirmKindNames[k] }

// ConfirmError is a failure to read whether a transaction landed. Which fields
// are set depends on Kind.
type ConfirmError struct {
	Kind ConfirmKind
	// Method is the RPC method whose result was not understood
	// (ConfirmUnexpectedResponse).
	Method string
	// Option names the ConfirmOptions field at fault (ConfirmInvalidOption).
	Option string
	// Cause is the error of the failed RPC request (ConfirmRPC).
	Cause error
}

// Error returns the failure and what to do next.
func (e *ConfirmError) Error() string {
	var message string
	switch e.Kind {
	case ConfirmRPC:
		message = fmt.Sprintf("the landing status could not be read: %v", e.Cause)
	case ConfirmUnexpectedResponse:
		message = fmt.Sprintf("the RPC returned an unexpected %s result", e.Method)
	case ConfirmInvalidOption:
		message = fmt.Sprintf("the option %s is not valid", e.Option)
	default:
		message = "the landing status could not be read"
	}
	return withNextStep(message, e.NextStep())
}

// Unwrap returns the error of the failed RPC request (ConfirmRPC).
func (e *ConfirmError) Unwrap() error { return e.Cause }

// NextStep is one sentence on what to do next.
func (e *ConfirmError) NextStep() string {
	switch e.Kind {
	case ConfirmRPC:
		return "Check the RPC endpoint and API key, then read the status again."
	case ConfirmUnexpectedResponse:
		return "Check that the endpoint is a Solana JSON-RPC endpoint."
	case ConfirmInvalidOption:
		return "Fix the option the message names."
	default:
		return "Report this as an SDK bug with the message."
	}
}
