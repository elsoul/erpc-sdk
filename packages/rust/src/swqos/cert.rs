//! The self-signed client certificate SWQoS Premium entries authenticate.
//!
//! The DER layout is the one Agave's `new_dummy_x509_certificate`
//! (`solana-tls-utils`, Apache-2.0) produces: a fixed template with the
//! Ed25519 public key spliced into the SubjectPublicKeyInfo. The X.509
//! signature is deliberately invalid; the peer authenticates the key through
//! the TLS 1.3 `CertificateVerify` message instead.
//!
//! The byte values are adapted from Agave commit
//! `889c59a6add6f8f9ee10aa604d8efd93cd788353` (tag `v4.5.0`); see
//! `THIRD_PARTY_NOTICES.md`.

use zeroize::Zeroizing;

/// Everything before the public key: TBSCertificate (version 3, serial
/// `0x0101010101010101`, issuer `CN=Solana node`, validity
/// 1970-01-01 to 4096-01-01, empty subject) up to the SPKI bit string.
const CERT_PREFIX: [u8; 100] = [
    0x30, 0x81, 0xf6, 0x30, 0x81, 0xa9, 0xa0, 0x03, 0x02, 0x01, 0x02, 0x02, 0x08, 0x01, 0x01, 0x01,
    0x01, 0x01, 0x01, 0x01, 0x01, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x30, 0x16, 0x31, 0x14,
    0x30, 0x12, 0x06, 0x03, 0x55, 0x04, 0x03, 0x0c, 0x0b, 0x53, 0x6f, 0x6c, 0x61, 0x6e, 0x61, 0x20,
    0x6e, 0x6f, 0x64, 0x65, 0x30, 0x20, 0x17, 0x0d, 0x37, 0x30, 0x30, 0x31, 0x30, 0x31, 0x30, 0x30,
    0x30, 0x30, 0x30, 0x30, 0x5a, 0x18, 0x0f, 0x34, 0x30, 0x39, 0x36, 0x30, 0x31, 0x30, 0x31, 0x30,
    0x30, 0x30, 0x30, 0x30, 0x30, 0x5a, 0x30, 0x00, 0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65,
    0x70, 0x03, 0x21, 0x00,
];

/// Everything after the public key: the subjectAltName `localhost` and
/// basicConstraints extensions, the signature algorithm, and a placeholder
/// signature of 64 `0xff` bytes.
const CERT_SUFFIX: [u8; 117] = [
    0xa3, 0x29, 0x30, 0x27, 0x30, 0x17, 0x06, 0x03, 0x55, 0x1d, 0x11, 0x01, 0x01, 0xff, 0x04, 0x0d,
    0x30, 0x0b, 0x82, 0x09, 0x6c, 0x6f, 0x63, 0x61, 0x6c, 0x68, 0x6f, 0x73, 0x74, 0x30, 0x0c, 0x06,
    0x03, 0x55, 0x1d, 0x13, 0x01, 0x01, 0xff, 0x04, 0x02, 0x30, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b,
    0x65, 0x70, 0x03, 0x41, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff,
];

/// PKCS#8 v1 `PrivateKeyInfo` prefix for an Ed25519 seed (RFC 8410, section 7).
const PKCS8_PREFIX: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];

/// DER of the `id-Ed25519` algorithm identifier (OID 1.3.101.112).
const ED25519_ALGORITHM: [u8; 7] = [0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70];

/// The client certificate DER for `public_key`.
pub(crate) fn client_certificate_der(public_key: &[u8; 32]) -> Vec<u8> {
    let mut der = Vec::with_capacity(CERT_PREFIX.len() + 32 + CERT_SUFFIX.len());
    der.extend_from_slice(&CERT_PREFIX);
    der.extend_from_slice(public_key);
    der.extend_from_slice(&CERT_SUFFIX);
    der
}

/// The PKCS#8 DER for an Ed25519 seed.
pub(crate) fn private_key_der(seed: &[u8; 32]) -> Zeroizing<Vec<u8>> {
    let mut der = Zeroizing::new(Vec::with_capacity(PKCS8_PREFIX.len() + 32));
    der.extend_from_slice(&PKCS8_PREFIX);
    der.extend_from_slice(seed);
    der
}

/// Reads the Ed25519 public key from a certificate's SubjectPublicKeyInfo by
/// walking the DER structure (never by searching for a byte pattern, which an
/// issuer field could imitate). Returns `None` for any other key type or a
/// malformed certificate.
pub(crate) fn ed25519_public_key(certificate: &[u8]) -> Option<[u8; 32]> {
    let (certificate, rest) = read_tlv(certificate, 0x30)?;
    if !rest.is_empty() {
        return None;
    }
    let (mut tbs, _) = read_tlv(certificate, 0x30)?;
    if tbs.first() == Some(&0xa0) {
        tbs = read_tlv(tbs, 0xa0)?.1;
    }
    // serialNumber, signature, issuer, validity, subject
    for tag in [0x02, 0x30, 0x30, 0x30, 0x30] {
        tbs = read_tlv(tbs, tag)?.1;
    }
    let (spki, _) = read_tlv(tbs, 0x30)?;
    let algorithm = spki.get(..ED25519_ALGORITHM.len())?;
    if algorithm != ED25519_ALGORITHM {
        return None;
    }
    let (bits, rest) = read_tlv(&spki[ED25519_ALGORITHM.len()..], 0x03)?;
    if !rest.is_empty() || bits.len() != 33 || bits[0] != 0 {
        return None;
    }
    bits[1..].try_into().ok()
}

/// Reads one DER element with the expected tag and returns its contents and
/// the bytes after it.
fn read_tlv(input: &[u8], tag: u8) -> Option<(&[u8], &[u8])> {
    let (&actual, rest) = input.split_first()?;
    if actual != tag {
        return None;
    }
    let (&first, rest) = rest.split_first()?;
    let (length, rest) = match first {
        0x00..=0x7f => (usize::from(first), rest),
        0x81 => {
            let (&length, rest) = rest.split_first()?;
            (usize::from(length), rest)
        }
        0x82 => {
            let bytes = rest.get(..2)?;
            (
                usize::from(u16::from_be_bytes([bytes[0], bytes[1]])),
                &rest[2..],
            )
        }
        _ => return None,
    };
    if rest.len() < length {
        return None;
    }
    Some(rest.split_at(length))
}
