package swqos

import (
	"bytes"
	"crypto/ed25519"
	"errors"
	"fmt"
	"io/fs"
	"os"
)

// Identity is the Ed25519 key that authenticates QUIC connections to SWQoS
// Premium.
//
// It is a connection credential only: it is never used to sign transactions.
// Printing an Identity, formatting it with any fmt verb, or encoding it as
// JSON shows only the public key, and the errors the constructors return
// never carry the key, the file path, or the variable name. Copies of an
// Identity share one secret, and Close overwrites it.
type Identity struct {
	key *identityKey
}

// identityKey holds the secret half once, so copying an Identity never copies
// the seed.
type identityKey struct {
	seed      [32]byte
	publicKey [32]byte
}

const (
	originKeypairBytes = "keypair bytes"
	originKeypairJSON  = "keypair JSON"
	originEnvironment  = "the environment variable passed to IdentityFromEnv"
	originFile         = "the file passed to IdentityFromFile"
	// The origins of an identity Connect reads for Config.IdentityEnv and
	// Config.IdentityFile, so an error names the option the caller used.
	originConfigEnvironment = "the environment variable named by Config.IdentityEnv"
	originConfigFile        = "the file named by Config.IdentityFile"
)

// IdentityFromSeed builds the identity from a 32-byte Ed25519 seed.
func IdentityFromSeed(seed [32]byte) *Identity {
	key := &identityKey{seed: seed}
	private := ed25519.NewKeyFromSeed(key.seed[:])
	copy(key.publicKey[:], private[32:])
	clear(private)
	return &Identity{key: key}
}

// IdentityFromKeypairBytes builds the identity from the 64-byte Solana
// keypair layout (seed followed by public key). The public half must match
// the seed.
func IdentityFromKeypairBytes(keypair []byte) (*Identity, error) {
	if len(keypair) != 64 {
		return nil, &ConfigError{
			Kind:    ConfigIdentityFormat,
			Origin:  originKeypairBytes,
			Problem: fmt.Sprintf("expected 64 bytes, found %d", len(keypair)),
		}
	}
	var seed [32]byte
	copy(seed[:], keypair[:32])
	identity := IdentityFromSeed(seed)
	clear(seed[:])
	if !bytes.Equal(identity.key.publicKey[:], keypair[32:]) {
		identity.Close()
		return nil, &ConfigError{Kind: ConfigIdentityMismatch, Origin: originKeypairBytes}
	}
	return identity, nil
}

// IdentityFromJSON parses a Solana keypair JSON array of 64 numbers (the
// solana-keygen file format).
func IdentityFromJSON(keypairJSON []byte) (*Identity, error) {
	return parseIdentityJSON(keypairJSON, originKeypairJSON)
}

// IdentityFromEnv reads a Solana keypair JSON array from the environment
// variable name.
//
// Errors never repeat name, so a key passed in its place is not shown.
func IdentityFromEnv(name string) (*Identity, error) {
	return identityFromEnv(name, originEnvironment)
}

func identityFromEnv(name, origin string) (*Identity, error) {
	value, ok := os.LookupEnv(name)
	if !ok {
		return nil, &ConfigError{Kind: ConfigIdentityEnvMissing, Origin: origin}
	}
	contents := []byte(value)
	defer clear(contents)
	return parseIdentityJSON(contents, origin)
}

// IdentityFromFile reads a Solana keypair JSON file. A leading "~" is not
// expanded.
//
// Errors never repeat the path, so a key passed in its place is not shown.
func IdentityFromFile(path string) (*Identity, error) {
	return identityFromFile(path, originFile)
}

func identityFromFile(path, origin string) (*Identity, error) {
	contents, err := os.ReadFile(path)
	if err != nil {
		return nil, &ConfigError{Kind: ConfigIdentityFile, Origin: origin, Reason: fileFailure(err)}
	}
	defer clear(contents)
	return parseIdentityJSON(contents, origin)
}

// fileFailure names why a read failed without the path the error carries.
func fileFailure(err error) string {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "not found"
	case errors.Is(err, fs.ErrPermission):
		return "permission denied"
	default:
		return "unreadable"
	}
}

// PublicKey returns the public key in base58.
func (i *Identity) PublicKey() string {
	if i == nil || i.key == nil {
		return ""
	}
	return base58Encode(i.key.publicKey[:])
}

// PublicKeyBytes returns the raw 32-byte public key.
func (i *Identity) PublicKeyBytes() [32]byte {
	if i == nil || i.key == nil {
		return [32]byte{}
	}
	return i.key.publicKey
}

// Close overwrites the secret seed in memory, best effort: copies the Go
// runtime or the operating system made earlier are not reachable. The
// identity must not be used to connect afterwards.
func (i *Identity) Close() {
	if i == nil || i.key == nil {
		return
	}
	clear(i.key.seed[:])
}

// String returns the public key in base58.
func (i Identity) String() string {
	return i.PublicKey()
}

// GoString returns the public key in a Go-syntax description. The secret is
// never part of it.
func (i Identity) GoString() string {
	return fmt.Sprintf("swqos.Identity{PublicKey: %q}", i.PublicKey())
}

// Format writes String for every fmt verb and GoString for %#v, so no verb or
// flag reaches the secret.
func (i Identity) Format(state fmt.State, verb rune) {
	text := i.String()
	if verb == 'v' && state.Flag('#') {
		text = i.GoString()
	}
	_, _ = state.Write([]byte(text))
}

// MarshalJSON encodes the public key only.
func (i Identity) MarshalJSON() ([]byte, error) {
	return fmt.Appendf(nil, `{"publicKey":%q}`, i.PublicKey()), nil
}

func parseIdentityJSON(contents []byte, origin string) (*Identity, error) {
	format := func(problem string) error {
		return &ConfigError{Kind: ConfigIdentityFormat, Origin: origin, Problem: problem}
	}
	trimmed := bytes.TrimSpace(contents)
	if len(trimmed) < 2 || trimmed[0] != '[' || trimmed[len(trimmed)-1] != ']' {
		return nil, format("expected a JSON array of 64 numbers")
	}
	inner := trimmed[1 : len(trimmed)-1]
	var keypair [64]byte
	defer clear(keypair[:])
	count := 0
	if len(bytes.TrimSpace(inner)) > 0 {
		for part := range bytes.SplitSeq(inner, []byte(",")) {
			if count >= len(keypair) {
				return nil, format("expected 64 numbers, found more")
			}
			value, ok := parseByte(bytes.TrimSpace(part))
			if !ok {
				return nil, format("every element must be a number from 0 to 255")
			}
			keypair[count] = value
			count++
		}
	}
	if count != len(keypair) {
		return nil, format(fmt.Sprintf("expected 64 numbers, found %d", count))
	}
	identity, err := IdentityFromKeypairBytes(keypair[:])
	var configError *ConfigError
	if errors.As(err, &configError) && configError.Kind == ConfigIdentityMismatch {
		return nil, &ConfigError{Kind: ConfigIdentityMismatch, Origin: origin}
	}
	return identity, err
}

// parseByte reads a decimal number from 0 to 255 without building a string
// from the digits.
func parseByte(digits []byte) (byte, bool) {
	if len(digits) == 0 {
		return 0, false
	}
	value := 0
	for _, digit := range digits {
		if digit < '0' || digit > '9' {
			return 0, false
		}
		value = value*10 + int(digit-'0')
		if value > 255 {
			return 0, false
		}
	}
	return byte(value), true
}
