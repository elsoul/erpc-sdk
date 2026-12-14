package swqos

import "bytes"

// The self-signed client certificate SWQoS Premium entries authenticate.
//
// The DER layout is the one Agave's new_dummy_x509_certificate
// (solana-tls-utils, Apache-2.0) produces: a fixed template with the Ed25519
// public key spliced into the SubjectPublicKeyInfo. The X.509 signature is
// deliberately invalid; the peer authenticates the key through the TLS 1.3
// CertificateVerify message instead. The byte values are adapted from Agave
// commit 889c59a6add6f8f9ee10aa604d8efd93cd788353 (tag v4.5.0); see
// THIRD_PARTY_NOTICES.md.

// certPrefix is everything before the public key: TBSCertificate (version 3,
// serial 0x0101010101010101, issuer CN=Solana node, validity 1970-01-01 to
// 4096-01-01, empty subject) up to the SPKI bit string.
var certPrefix = [100]byte{
	0x30, 0x81, 0xf6, 0x30, 0x81, 0xa9, 0xa0, 0x03, 0x02, 0x01, 0x02, 0x02, 0x08, 0x01, 0x01, 0x01,
	0x01, 0x01, 0x01, 0x01, 0x01, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x30, 0x16, 0x31, 0x14,
	0x30, 0x12, 0x06, 0x03, 0x55, 0x04, 0x03, 0x0c, 0x0b, 0x53, 0x6f, 0x6c, 0x61, 0x6e, 0x61, 0x20,
	0x6e, 0x6f, 0x64, 0x65, 0x30, 0x20, 0x17, 0x0d, 0x37, 0x30, 0x30, 0x31, 0x30, 0x31, 0x30, 0x30,
	0x30, 0x30, 0x30, 0x30, 0x5a, 0x18, 0x0f, 0x34, 0x30, 0x39, 0x36, 0x30, 0x31, 0x30, 0x31, 0x30,
	0x30, 0x30, 0x30, 0x30, 0x30, 0x5a, 0x30, 0x00, 0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65,
	0x70, 0x03, 0x21, 0x00,
}

// certSuffix is everything after the public key: the subjectAltName
// localhost and basicConstraints extensions, the signature algorithm, and a
// placeholder signature of 64 0xff bytes.
var certSuffix = [117]byte{
	0xa3, 0x29, 0x30, 0x27, 0x30, 0x17, 0x06, 0x03, 0x55, 0x1d, 0x11, 0x01, 0x01, 0xff, 0x04, 0x0d,
	0x30, 0x0b, 0x82, 0x09, 0x6c, 0x6f, 0x63, 0x61, 0x6c, 0x68, 0x6f, 0x73, 0x74, 0x30, 0x0c, 0x06,
	0x03, 0x55, 0x1d, 0x13, 0x01, 0x01, 0xff, 0x04, 0x02, 0x30, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b,
	0x65, 0x70, 0x03, 0x41, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
	0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
	0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
	0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
	0xff, 0xff, 0xff, 0xff, 0xff,
}

// ed25519Algorithm is the DER of the id-Ed25519 algorithm identifier
// (OID 1.3.101.112).
var ed25519Algorithm = [7]byte{0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70}

// ClientCertificateDER returns the client certificate DER for publicKey, the
// bytes presented in the TLS handshake. It is the same 249 bytes the Rust SDK
// presents.
func ClientCertificateDER(publicKey [32]byte) []byte {
	der := make([]byte, 0, len(certPrefix)+len(publicKey)+len(certSuffix))
	der = append(der, certPrefix[:]...)
	der = append(der, publicKey[:]...)
	der = append(der, certSuffix[:]...)
	return der
}

// CertificatePublicKey reads the Ed25519 public key from a certificate's
// SubjectPublicKeyInfo by walking the DER structure, never by searching for a
// byte pattern, which an issuer field could imitate. It reports false for any
// other key type or a malformed certificate.
func CertificatePublicKey(certificate []byte) ([32]byte, bool) {
	var key [32]byte
	outer, rest, ok := readTLV(certificate, 0x30)
	if !ok || len(rest) != 0 {
		return key, false
	}
	tbs, _, ok := readTLV(outer, 0x30)
	if !ok {
		return key, false
	}
	if len(tbs) > 0 && tbs[0] == 0xa0 {
		if _, tbs, ok = readTLV(tbs, 0xa0); !ok {
			return key, false
		}
	}
	// serialNumber, signature, issuer, validity, subject
	for _, tag := range [...]byte{0x02, 0x30, 0x30, 0x30, 0x30} {
		if _, tbs, ok = readTLV(tbs, tag); !ok {
			return key, false
		}
	}
	spki, _, ok := readTLV(tbs, 0x30)
	if !ok || !bytes.HasPrefix(spki, ed25519Algorithm[:]) {
		return key, false
	}
	bits, rest, ok := readTLV(spki[len(ed25519Algorithm):], 0x03)
	if !ok || len(rest) != 0 || len(bits) != 33 || bits[0] != 0 {
		return key, false
	}
	copy(key[:], bits[1:])
	return key, true
}

// readTLV reads one DER element with the expected tag and returns its contents
// and the bytes after it.
func readTLV(input []byte, tag byte) (contents, rest []byte, ok bool) {
	if len(input) < 2 || input[0] != tag {
		return nil, nil, false
	}
	first := input[1]
	input = input[2:]
	var length int
	switch {
	case first <= 0x7f:
		length = int(first)
	case first == 0x81:
		if len(input) < 1 {
			return nil, nil, false
		}
		length, input = int(input[0]), input[1:]
	case first == 0x82:
		if len(input) < 2 {
			return nil, nil, false
		}
		length, input = int(input[0])<<8|int(input[1]), input[2:]
	default:
		return nil, nil, false
	}
	if len(input) < length {
		return nil, nil, false
	}
	return input[:length], input[length:], true
}
