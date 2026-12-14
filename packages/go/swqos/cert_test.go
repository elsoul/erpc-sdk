package swqos

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"
)

type certificateVectors struct {
	Vectors []struct {
		Name                 string `json:"name"`
		PublicKeyHex         string `json:"publicKeyHex"`
		CertificateDERHex    string `json:"certificateDerHex"`
		CertificateDERSHA256 string `json:"certificateDerSha256"`
	} `json:"vectors"`
}

func TestClientCertificateMatchesEverySharedVector(t *testing.T) {
	raw, err := os.ReadFile("../../../registry/swqos-certificate-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors certificateVectors
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	if len(vectors.Vectors) == 0 {
		t.Fatal("the shared certificate vectors are empty")
	}
	for _, vector := range vectors.Vectors {
		publicKey, err := hex.DecodeString(vector.PublicKeyHex)
		if err != nil || len(publicKey) != 32 {
			t.Fatalf("%s: public key %q is not 32 hex bytes", vector.Name, vector.PublicKeyHex)
		}
		certificate := ClientCertificateDER([32]byte(publicKey))
		if got := hex.EncodeToString(certificate); got != vector.CertificateDERHex {
			t.Errorf("%s: certificate = %s, want %s", vector.Name, got, vector.CertificateDERHex)
		}
		digest := sha256.Sum256(certificate)
		if got := hex.EncodeToString(digest[:]); got != vector.CertificateDERSHA256 {
			t.Errorf("%s: sha256 = %s, want %s", vector.Name, got, vector.CertificateDERSHA256)
		}
	}
}

func TestCertificateKeyComesFromTheSubjectPublicKeyInfoNotALookalike(t *testing.T) {
	real := IdentityFromSeed(randomSeed(t)).PublicKeyBytes()
	decoy := IdentityFromSeed(randomSeed(t)).PublicKeyBytes()
	template := ClientCertificateDER(real)

	// Replace the 11-byte issuer common name with a 44-byte UTF8String that
	// holds the Ed25519 SPKI prefix followed by the decoy key.
	spkiPrefix := []byte{0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00}
	commonName := append(append([]byte{}, spkiPrefix...), decoy[:]...)
	const issuerStart = 28
	if !bytes.Equal(template[issuerStart:issuerStart+2], []byte{0x30, 0x16}) {
		t.Fatal("the template's issuer is not where the test expects it")
	}
	issuer := append([]byte{0x30, 0x37, 0x31, 0x35, 0x30, 0x33, 0x06, 0x03, 0x55, 0x04, 0x03, 0x0c, 0x2c}, commonName...)
	tbsBody := append([]byte{}, template[6:issuerStart]...)
	tbsBody = append(tbsBody, issuer...)
	tbsBody = append(tbsBody, template[issuerStart+24:175]...)
	body := append([]byte{0x30, 0x81, byte(len(tbsBody))}, tbsBody...)
	body = append(body, template[175:]...)
	lookalike := append([]byte{0x30, 0x82, byte(len(body) >> 8), byte(len(body))}, body...)

	if bytes.Index(lookalike, spkiPrefix) >= 0x40 {
		t.Fatal("the decoy must come before the real key")
	}
	for name, certificate := range map[string][]byte{"template": template, "lookalike": lookalike} {
		got, ok := CertificatePublicKey(certificate)
		if !ok || got != real {
			t.Errorf("%s: key %x (ok=%v), want %x", name, got, ok, real)
		}
	}
	if _, ok := CertificatePublicKey(template[:len(template)-1]); ok {
		t.Error("a certificate with a byte missing was read")
	}
}
