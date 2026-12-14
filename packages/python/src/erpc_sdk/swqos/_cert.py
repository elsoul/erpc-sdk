"""The self-signed client certificate SWQoS Premium entries authenticate.

The DER layout is the one Agave's `new_dummy_x509_certificate`
(`solana-tls-utils`, Apache-2.0) produces: a fixed template with the Ed25519
public key spliced into the SubjectPublicKeyInfo. The X.509 signature is
deliberately invalid; the peer authenticates the key through the TLS 1.3
`CertificateVerify` message instead.

The byte values are adapted from Agave commit
`889c59a6add6f8f9ee10aa604d8efd93cd788353` (tag `v4.5.0`); see
`THIRD_PARTY_NOTICES.md`.
"""

from __future__ import annotations

# Everything before the public key: TBSCertificate (version 3, serial
# 0x0101010101010101, issuer CN=Solana node, validity 1970-01-01 to 4096-01-01,
# empty subject) up to the SPKI bit string.
_CERT_PREFIX = bytes.fromhex(
    "3081f63081a9a00302010202080101010101010101300506032b657030163114"
    "301206035504030c0b536f6c616e61206e6f64653020170d3730303130313030"
    "303030305a180f34303936303130313030303030305a3000302a300506032b65"
    "70032100"
)

# Everything after the public key: the subjectAltName `localhost` and
# basicConstraints extensions, the signature algorithm, and a placeholder
# signature of 64 0xff bytes.
_CERT_SUFFIX = bytes.fromhex(
    "a329302730170603551d110101ff040d300b82096c6f63616c686f7374300c06"
    "03551d130101ff04023000300506032b6570034100ffffffffffffffffffffff"
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
    "ffffffffffffffffffffffffffffffffffffffffff"
)

# DER of the `id-Ed25519` algorithm identifier (OID 1.3.101.112).
_ED25519_ALGORITHM = bytes([0x30, 0x05, 0x06, 0x03, 0x2B, 0x65, 0x70])


def client_certificate_der(public_key: bytes | bytearray | memoryview) -> bytes:
    """The client certificate DER the SDK presents for `public_key` (32 bytes).

    Exposed so the layout can be compared with other Solana QUIC clients.
    """
    if not isinstance(public_key, (bytes, bytearray, memoryview)):
        raise TypeError("public_key must be bytes-like")
    key = bytes(public_key)
    if len(key) != 32:
        raise ValueError("public_key must be 32 bytes")
    return _CERT_PREFIX + key + _CERT_SUFFIX


def certificate_public_key(certificate: bytes | bytearray | memoryview) -> bytes | None:
    """The Ed25519 public key in a certificate's SubjectPublicKeyInfo.

    Read by walking the DER structure, never by searching for a byte pattern,
    which an issuer field could imitate. Returns `None` for any other key type
    or a malformed certificate.
    """
    if not isinstance(certificate, (bytes, bytearray, memoryview)):
        raise TypeError("certificate must be bytes-like")
    return _ed25519_public_key(bytes(certificate))


def _ed25519_public_key(certificate: bytes) -> bytes | None:
    outer = _read_tlv(certificate, 0x30)
    if outer is None or outer[1]:
        return None
    inner = _read_tlv(outer[0], 0x30)
    if inner is None:
        return None
    tbs = inner[0]
    if tbs[:1] == b"\xa0":
        version = _read_tlv(tbs, 0xA0)
        if version is None:
            return None
        tbs = version[1]
    # serialNumber, signature, issuer, validity, subject
    for tag in (0x02, 0x30, 0x30, 0x30, 0x30):
        element = _read_tlv(tbs, tag)
        if element is None:
            return None
        tbs = element[1]
    spki = _read_tlv(tbs, 0x30)
    if spki is None or not spki[0].startswith(_ED25519_ALGORITHM):
        return None
    bit_string = _read_tlv(spki[0][len(_ED25519_ALGORITHM) :], 0x03)
    if bit_string is None:
        return None
    bits, rest = bit_string
    if rest or len(bits) != 33 or bits[0] != 0:
        return None
    return bits[1:]


def _read_tlv(data: bytes, tag: int) -> tuple[bytes, bytes] | None:
    """One DER element with the expected tag: its contents and the bytes after it."""
    if len(data) < 2 or data[0] != tag:
        return None
    first = data[1]
    rest = data[2:]
    if first <= 0x7F:
        length = first
    elif first == 0x81:
        if len(rest) < 1:
            return None
        length, rest = rest[0], rest[1:]
    elif first == 0x82:
        if len(rest) < 2:
            return None
        length, rest = int.from_bytes(rest[:2], "big"), rest[2:]
    else:
        return None
    if len(rest) < length:
        return None
    return rest[:length], rest[length:]
