package swqos

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func randomSeed(t *testing.T) [32]byte {
	t.Helper()
	var seed [32]byte
	if _, err := rand.Read(seed[:]); err != nil {
		t.Fatal(err)
	}
	return seed
}

// keypairJSON renders the solana-keygen file format: seed then public key.
func keypairJSON(seed, publicKey [32]byte) []byte {
	numbers := make([]string, 0, 64)
	for _, value := range append(seed[:], publicKey[:]...) {
		numbers = append(numbers, strconv.Itoa(int(value)))
	}
	return []byte("[" + strings.Join(numbers, ",") + "]")
}

func configKind(t *testing.T, err error) ConfigKind {
	t.Helper()
	var configError *ConfigError
	if !errors.As(err, &configError) {
		t.Fatalf("error %v is not a *ConfigError", err)
	}
	return configError.Kind
}

func TestIdentityAcceptsEveryKeypairFormAndRejectsAMismatchedPublicHalf(t *testing.T) {
	// RFC 8032 section 7.1 test 1 pins the public key derivation.
	var rfcSeed [32]byte
	copy(rfcSeed[:], mustHex(t, "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))
	rfc := IdentityFromSeed(rfcSeed)
	wantRFC := mustHex(t, "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
	if got := rfc.PublicKeyBytes(); !bytes.Equal(got[:], wantRFC) {
		t.Fatalf("public key = %x, want %x", got, wantRFC)
	}

	seed := randomSeed(t)
	identity := IdentityFromSeed(seed)
	publicKey := identity.PublicKeyBytes()
	keypair := keypairJSON(seed, publicKey)
	raw := append(seed[:], publicKey[:]...)
	path := filepath.Join(t.TempDir(), "keypair.json")
	if err := os.WriteFile(path, keypair, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ERPC_SWQOS_TEST_IDENTITY", string(keypair))

	forms := map[string]func() (*Identity, error){
		"keypair bytes": func() (*Identity, error) { return IdentityFromKeypairBytes(raw) },
		"json":          func() (*Identity, error) { return IdentityFromJSON(keypair) },
		"env":           func() (*Identity, error) { return IdentityFromEnv("ERPC_SWQOS_TEST_IDENTITY") },
		"file":          func() (*Identity, error) { return IdentityFromFile(path) },
	}
	for name, parse := range forms {
		parsed, err := parse()
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if parsed.PublicKey() != identity.PublicKey() {
			t.Errorf("%s: public key %s, want %s", name, parsed.PublicKey(), identity.PublicKey())
		}
	}
	if want := base58Encode(publicKey[:]); identity.PublicKey() != want {
		t.Errorf("PublicKey() = %s, want %s", identity.PublicKey(), want)
	}

	other := IdentityFromSeed(randomSeed(t)).PublicKeyBytes()
	_, err := IdentityFromJSON(keypairJSON(seed, other))
	if kind := configKind(t, err); kind != ConfigIdentityMismatch {
		t.Errorf("mismatched public half: kind %v, want %v", kind, ConfigIdentityMismatch)
	}
	_, err = IdentityFromKeypairBytes(append(seed[:], other[:]...))
	if kind := configKind(t, err); kind != ConfigIdentityMismatch {
		t.Errorf("mismatched keypair bytes: kind %v, want %v", kind, ConfigIdentityMismatch)
	}
	_, err = IdentityFromEnv("ERPC_SWQOS_TEST_IDENTITY_THAT_IS_NOT_SET")
	if kind := configKind(t, err); kind != ConfigIdentityEnvMissing {
		t.Errorf("unset variable: kind %v, want %v", kind, ConfigIdentityEnvMissing)
	}
	for name, input := range map[string][]byte{
		"not an array": []byte("123"),
		"too short":    []byte("[1,2,3]"),
		"too long":     append(bytes.TrimSuffix(keypair, []byte("]")), []byte(",1]")...),
		"out of range": bytes.Replace(keypair, []byte("["), []byte("[256,"), 1),
		"empty":        []byte("[]"),
	} {
		_, err := IdentityFromJSON(input)
		if kind := configKind(t, err); kind != ConfigIdentityFormat {
			t.Errorf("%s: kind %v, want %v", name, kind, ConfigIdentityFormat)
		}
	}
}

func mustHex(t *testing.T, text string) []byte {
	t.Helper()
	decoded, err := hex.DecodeString(text)
	if err != nil {
		t.Fatal(err)
	}
	return decoded
}

func TestIdentityOutputAndErrorsNeverContainTheSecret(t *testing.T) {
	seed := randomSeed(t)
	identity := IdentityFromSeed(seed)
	publicKey := identity.PublicKeyBytes()
	keypair := append(seed[:], publicKey[:]...)
	json64 := string(keypairJSON(seed, publicKey))
	commaSeparated := make([]string, 0, 32)
	digits := ""
	for _, value := range seed {
		commaSeparated = append(commaSeparated, strconv.Itoa(int(value)))
		digits += strconv.Itoa(int(value))
	}
	base58Keypair := base58Encode(keypair)
	secrets := []string{
		fmt.Sprintf("%v", seed),
		fmt.Sprintf("%v", keypair),
		strings.Join(commaSeparated, ","),
		strings.Join(commaSeparated, " "),
		digits,
		hex.EncodeToString(seed[:]),
		strings.ToUpper(hex.EncodeToString(seed[:])),
		base58Encode(seed[:]),
		base58Keypair,
		base64.StdEncoding.EncodeToString(seed[:]),
		base64.RawStdEncoding.EncodeToString(keypair),
		base64.RawURLEncoding.EncodeToString(keypair),
		base32.StdEncoding.EncodeToString(seed[:]),
		base32.StdEncoding.EncodeToString(keypair),
	}

	type holder struct {
		Identity *Identity
		Copy     Identity
	}
	var logged bytes.Buffer
	slog.New(slog.NewTextHandler(&logged, nil)).Info("identity", "identity", identity)
	slog.New(slog.NewJSONHandler(&logged, nil)).Info("identity", "identity", identity)
	encoded, err := json.Marshal(holder{Identity: identity, Copy: *identity})
	if err != nil {
		t.Fatal(err)
	}
	rendered := []string{
		logged.String(),
		string(encoded),
		identity.String(),
		identity.GoString(),
		fmt.Sprint(identity),
		fmt.Sprint(*identity),
		fmt.Sprint(holder{Identity: identity, Copy: *identity}),
	}
	for _, verb := range []string{"%v", "%+v", "%#v", "%s", "%q", "%x", "%X", "%d", "%T", "%p", "%08.3v"} {
		rendered = append(rendered,
			fmt.Sprintf(verb, identity),
			fmt.Sprintf(verb, *identity),
			fmt.Sprintf(verb, holder{Identity: identity, Copy: *identity}),
			fmt.Sprintf(verb, []*Identity{identity}),
			fmt.Sprintf(verb, map[string]*Identity{"identity": identity}),
		)
	}

	other := IdentityFromSeed(randomSeed(t)).PublicKeyBytes()
	_, mismatch := IdentityFromJSON(keypairJSON(seed, other))
	rendered = append(rendered, mismatch.Error(), fmt.Sprintf("%+v", mismatch), fmt.Sprintf("%#v", mismatch))

	// Whatever is passed as the variable name or the file path (a key in any
	// encoding or wrapping, or a plain name and path), it is not repeated.
	for _, passed := range []string{
		json64,
		strings.ToUpper(hex.EncodeToString(seed[:])),
		digits,
		strings.Join(commaSeparated, ","),
		base58Keypair,
		base64.StdEncoding.EncodeToString(keypair),
		base64.RawURLEncoding.EncodeToString(keypair),
		base32.StdEncoding.EncodeToString(seed[:]),
		"0x" + hex.EncodeToString(seed[:]),
		`"` + base58Keypair + `"`,
		"\ufeff" + json64,
		`{"secretKey": ` + json64 + `}`,
		"SWQOS_IDENTITY=" + json64,
		"ERPC_SWQOS_TEST_IDENTITY_THAT_IS_NOT_SET",
		"missing-swqos-identity.json",
	} {
		for name, read := range map[string]func(string) (*Identity, error){
			"IdentityFromEnv":  IdentityFromEnv,
			"IdentityFromFile": IdentityFromFile,
		} {
			_, err := read(passed)
			if err == nil {
				t.Fatalf("%s(%q) succeeded", name, passed)
			}
			for _, text := range []string{err.Error(), fmt.Sprintf("%+v", err), fmt.Sprintf("%#v", err)} {
				if strings.Contains(text, passed) {
					t.Errorf("%s repeats its argument: %s", name, text)
				}
				rendered = append(rendered, text)
			}
		}
	}

	for _, text := range rendered {
		for _, secret := range secrets {
			if strings.Contains(text, secret) {
				t.Errorf("output %q contains the secret %q", text, secret)
			}
		}
	}
	if got, want := fmt.Sprintf("%#v", identity), fmt.Sprintf("swqos.Identity{PublicKey: %q}", identity.PublicKey()); got != want {
		t.Errorf("%%#v = %s, want %s", got, want)
	}
	if got := fmt.Sprintf("%+v", identity); got != identity.PublicKey() {
		t.Errorf("%%+v = %s, want the public key", got)
	}
}

func TestIdentityCloseOverwritesTheSeed(t *testing.T) {
	seed := randomSeed(t)
	identity := IdentityFromSeed(seed)
	copyOfIdentity := *identity
	publicKey := identity.PublicKey()
	if identity.key.seed != seed {
		t.Fatal("the identity does not hold the seed it was built from")
	}
	identity.Close()
	if identity.key.seed != ([32]byte{}) || copyOfIdentity.key.seed != ([32]byte{}) {
		t.Error("Close left the seed in memory")
	}
	if identity.PublicKey() != publicKey {
		t.Error("Close changed the public key")
	}
	identity.Close()
}

func TestIdentityIsReadFromAKeypairFile(t *testing.T) {
	seed := randomSeed(t)
	want := IdentityFromSeed(seed)
	path := filepath.Join(t.TempDir(), "id.json")
	// solana-keygen writes the array on one line; editors add a newline.
	contents := append(keypairJSON(seed, want.PublicKeyBytes()), '\n')
	if err := os.WriteFile(path, contents, 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := IdentityFromFile(path)
	if err != nil {
		t.Fatal(err)
	}
	private := ed25519.NewKeyFromSeed(seed[:])
	if got.PublicKey() != base58Encode(private[32:]) {
		t.Errorf("public key %s was not derived from the file's seed", got.PublicKey())
	}
	_, err = IdentityFromFile(filepath.Join(filepath.Dir(path), "missing.json"))
	var configError *ConfigError
	if !errors.As(err, &configError) || configError.Kind != ConfigIdentityFile || configError.Reason != "not found" {
		t.Errorf("a missing file gave %v, want ConfigIdentityFile (not found)", err)
	}

	// Config.IdentityFile reaches the same identity through Connect: an entry
	// that accepts only this key lets the client in.
	entry := startEntry(t, entryOptions{allowlist: [][32]byte{want.PublicKeyBytes()}})
	config := configFor(nil, entryAt{Frankfurt, entry})
	config.IdentityFile = path
	client := connectTo(t, config)
	if client.Identity() != want.PublicKey() {
		t.Errorf("the client's identity is %s, want the file's %s", client.Identity(), want.PublicKey())
	}
}

func TestAnIdentityFileMistakeNamesTheConfigFieldTheCallerSet(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "missing.json")
	_, err := Connect(t.Context(), Config{IdentityFile: missing, Regions: []Region{Frankfurt}})
	var configError *ConfigError
	if !errors.As(err, &configError) || configError.Kind != ConfigIdentityFile {
		t.Fatalf("a missing file gave %v, want ConfigIdentityFile", err)
	}
	message := err.Error()
	if !strings.Contains(message, "Config.IdentityFile") || strings.Contains(message, "IdentityFromFile") {
		t.Errorf("message %q does not name Config.IdentityFile alone", message)
	}
	if strings.Contains(message, missing) {
		t.Errorf("message %q carries the file path", message)
	}
}
