package swqos

import "bytes"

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

// advanceNonceData is the SystemInstruction::AdvanceNonceAccount instruction
// data.
var advanceNonceData = [4]byte{4, 0, 0, 0}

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

// messageFacts is what the parser read about the message, for
// finishSignatures.
type messageFacts struct {
	recentBlockhash [32]byte
	accountKeys     []byte
	// firstInstruction is set when the message has an instruction.
	firstInstruction *instructionFacts
}

type instructionFacts struct {
	programIndex byte
	data         []byte
}

// usesDurableNonce is the rule of VersionedTransaction::uses_durable_nonce:
// instruction 0 calls the System Program (a static account key) with
// AdvanceNonceAccount data.
func (m messageFacts) usesDurableNonce() bool {
	if m.firstInstruction == nil {
		return false
	}
	start := int(m.firstInstruction.programIndex) * addressBytes
	end := start + addressBytes
	if end > len(m.accountKeys) {
		return false
	}
	return allZero(m.accountKeys[start:end]) &&
		bytes.HasPrefix(m.firstInstruction.data, advanceNonceData[:])
}

func allZero(data []byte) bool {
	for _, value := range data {
		if value != 0 {
			return false
		}
	}
	return true
}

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

type reader struct {
	bytes  []byte
	offset int
	format TransactionFormat
}

func (r *reader) truncated() error {
	return &CheckError{Kind: CheckTruncated, Format: r.format}
}

func (r *reader) malformed(reason string) error {
	return &CheckError{Kind: CheckMalformed, Format: r.format, Reason: reason}
}

func (r *reader) take(count int) ([]byte, error) {
	if count < 0 || count > len(r.bytes)-r.offset {
		return nil, r.truncated()
	}
	slice := r.bytes[r.offset : r.offset+count]
	r.offset += count
	return slice, nil
}

func (r *reader) byte() (byte, error) {
	slice, err := r.take(1)
	if err != nil {
		return 0, err
	}
	return slice[0], nil
}

// compactU16 reads a compact-u16 (Solana short_vec) length: one to three
// bytes, seven bits each, canonical encoding only.
func (r *reader) compactU16() (int, error) {
	value := 0
	for index := range 3 {
		current, err := r.byte()
		if err != nil {
			return 0, err
		}
		if index == 2 && current > 0x03 {
			return 0, r.malformed("compact length does not fit in 16 bits")
		}
		value |= int(current&0x7f) << (7 * index)
		if current&0x80 == 0 {
			if index > 0 && current == 0 {
				return 0, r.malformed("compact length is not canonically encoded")
			}
			return value, nil
		}
	}
	return 0, r.malformed("compact length is longer than three bytes")
}

func (r *reader) skipItems(count, width int) error {
	_, err := r.take(count * width)
	return err
}

func (r *reader) finish() error {
	if extra := len(r.bytes) - r.offset; extra != 0 {
		return &CheckError{Kind: CheckTrailingBytes, Format: r.format, Extra: extra}
	}
	return nil
}

// parseSignatureFirst parses legacy and v0: compact signature count,
// signatures, then the message.
func parseSignatureFirst(transaction []byte) (CheckedTransaction, error) {
	r := &reader{bytes: transaction}
	signatureCount, err := r.compactU16()
	if err != nil {
		return CheckedTransaction{}, err
	}
	signaturesStart := r.offset
	if err := r.skipItems(signatureCount, signatureBytes); err != nil {
		return CheckedTransaction{}, err
	}
	signatures := transaction[signaturesStart:r.offset]

	first, err := r.byte()
	if err != nil {
		return CheckedTransaction{}, err
	}
	var format TransactionFormat
	var requiredSignatures byte
	switch {
	case first&messageVersionPrefix == 0:
		format, requiredSignatures = FormatLegacy, first
	case first == messageVersionPrefix:
		r.format = FormatV0
		if requiredSignatures, err = r.byte(); err != nil {
			return CheckedTransaction{}, err
		}
		format = FormatV0
	default:
		return CheckedTransaction{}, &CheckError{Kind: CheckUnsupportedFormat, FirstByte: first}
	}
	r.format = format
	// num_readonly_signed_accounts, num_readonly_unsigned_accounts
	if _, err := r.take(2); err != nil {
		return CheckedTransaction{}, err
	}
	accountCount, err := r.compactU16()
	if err != nil {
		return CheckedTransaction{}, err
	}
	keysStart := r.offset
	if err := r.skipItems(accountCount, addressBytes); err != nil {
		return CheckedTransaction{}, err
	}
	accountKeys := transaction[keysStart:r.offset]
	var facts messageFacts
	facts.accountKeys = accountKeys
	blockhash, err := r.take(32)
	if err != nil {
		return CheckedTransaction{}, err
	}
	copy(facts.recentBlockhash[:], blockhash)
	instructionCount, err := r.compactU16()
	if err != nil {
		return CheckedTransaction{}, err
	}
	for range instructionCount {
		programIndex, err := r.byte()
		if err != nil {
			return CheckedTransaction{}, err
		}
		accounts, err := r.compactU16()
		if err != nil {
			return CheckedTransaction{}, err
		}
		if _, err := r.take(accounts); err != nil {
			return CheckedTransaction{}, err
		}
		dataLength, err := r.compactU16()
		if err != nil {
			return CheckedTransaction{}, err
		}
		data, err := r.take(dataLength)
		if err != nil {
			return CheckedTransaction{}, err
		}
		if facts.firstInstruction == nil {
			facts.firstInstruction = &instructionFacts{programIndex: programIndex, data: data}
		}
	}
	if format == FormatV0 {
		lookupCount, err := r.compactU16()
		if err != nil {
			return CheckedTransaction{}, err
		}
		for range lookupCount {
			if _, err := r.take(addressBytes); err != nil {
				return CheckedTransaction{}, err
			}
			for range 2 { // writable indexes, then readonly indexes
				length, err := r.compactU16()
				if err != nil {
					return CheckedTransaction{}, err
				}
				if _, err := r.take(length); err != nil {
					return CheckedTransaction{}, err
				}
			}
		}
	}
	if err := r.finish(); err != nil {
		return CheckedTransaction{}, err
	}
	return finishSignatures(format, len(transaction), int(requiredSignatures), signatureCount, signatures, facts)
}

// parseV1 parses SIMD-0385: version byte, fixed header, addresses, config
// values, instruction headers and payloads, then num_required_signatures
// signatures with no length prefix.
func parseV1(transaction []byte) (CheckedTransaction, error) {
	r := &reader{bytes: transaction, format: FormatV1}
	if _, err := r.byte(); err != nil {
		return CheckedTransaction{}, err
	}
	requiredSignatures, err := r.byte()
	if err != nil {
		return CheckedTransaction{}, err
	}
	// num_readonly_signed_accounts, num_readonly_unsigned_accounts
	if _, err := r.take(2); err != nil {
		return CheckedTransaction{}, err
	}
	maskBytes, err := r.take(4)
	if err != nil {
		return CheckedTransaction{}, err
	}
	mask := uint32(maskBytes[0]) | uint32(maskBytes[1])<<8 | uint32(maskBytes[2])<<16 | uint32(maskBytes[3])<<24
	if mask&^uint32(v1KnownConfigBits) != 0 {
		return CheckedTransaction{}, r.malformed("config mask sets a bit the v1 format does not define")
	}
	priorityFee := mask & v1PriorityFeeBits
	if priorityFee != 0 && priorityFee != v1PriorityFeeBits {
		return CheckedTransaction{}, r.malformed("config mask sets only one of the two priority fee bits")
	}
	var facts messageFacts
	blockhash, err := r.take(32)
	if err != nil {
		return CheckedTransaction{}, err
	}
	copy(facts.recentBlockhash[:], blockhash)
	instructionCount, err := r.byte()
	if err != nil {
		return CheckedTransaction{}, err
	}
	addressCount, err := r.byte()
	if err != nil {
		return CheckedTransaction{}, err
	}
	keysStart := r.offset
	if err := r.skipItems(int(addressCount), addressBytes); err != nil {
		return CheckedTransaction{}, err
	}
	facts.accountKeys = transaction[keysStart:r.offset]
	configBytes := 4 * popcount((mask>>2)&0b111)
	if priorityFee != 0 {
		configBytes += 8
	}
	if _, err := r.take(configBytes); err != nil {
		return CheckedTransaction{}, err
	}
	headers, err := r.take(int(instructionCount) * 4)
	if err != nil {
		return CheckedTransaction{}, err
	}
	for index := 0; index < len(headers); index += 4 {
		header := headers[index : index+4]
		accounts := int(header[1])
		dataLength := int(header[2]) | int(header[3])<<8
		payload, err := r.take(accounts + dataLength)
		if err != nil {
			return CheckedTransaction{}, err
		}
		if facts.firstInstruction == nil {
			facts.firstInstruction = &instructionFacts{programIndex: header[0], data: payload[accounts:]}
		}
	}
	signatureCount := int(requiredSignatures)
	signaturesStart := r.offset
	if err := r.skipItems(signatureCount, signatureBytes); err != nil {
		return CheckedTransaction{}, err
	}
	signatures := transaction[signaturesStart:r.offset]
	if err := r.finish(); err != nil {
		return CheckedTransaction{}, err
	}
	return finishSignatures(FormatV1, len(transaction), signatureCount, signatureCount, signatures, facts)
}

func popcount(value uint32) int {
	count := 0
	for ; value != 0; value &= value - 1 {
		count++
	}
	return count
}

func finishSignatures(format TransactionFormat, size, required, present int, signatures []byte, message messageFacts) (CheckedTransaction, error) {
	if required != present {
		return CheckedTransaction{}, &CheckError{Kind: CheckSignatureCountMismatch, Required: required, Present: present}
	}
	if required == 0 {
		return CheckedTransaction{}, &CheckError{
			Kind:   CheckMalformed,
			Format: format,
			Reason: "the message requires no signatures, so there is no fee payer",
		}
	}
	for index := 0; index < len(signatures); index += signatureBytes {
		if allZero(signatures[index : index+signatureBytes]) {
			return CheckedTransaction{}, &CheckError{Kind: CheckEmptySignature, Index: index / signatureBytes}
		}
	}
	checked := CheckedTransaction{
		format:           format,
		size:             size,
		signatureCount:   present,
		recentBlockhash:  message.recentBlockhash,
		usesDurableNonce: message.usesDurableNonce(),
	}
	copy(checked.firstSignature[:], signatures[:signatureBytes])
	return checked, nil
}
