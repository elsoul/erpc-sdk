from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

import pytest

from erpc_sdk.swqos import SwqosIdentity, certificate_public_key, client_certificate_der

_ROOT = Path(__file__).resolve().parents[3]
_VECTORS = json.loads((_ROOT / "registry" / "swqos-certificate-vectors.json").read_text())

_SPKI_PREFIX = bytes([0x30, 0x2A, 0x30, 0x05, 0x06, 0x03, 0x2B, 0x65, 0x70, 0x03, 0x21, 0x00])


def test_client_certificate_matches_every_shared_vector() -> None:
    assert len(_VECTORS["vectors"]) >= 3

    for vector in _VECTORS["vectors"]:
        certificate = client_certificate_der(bytes.fromhex(vector["publicKeyHex"]))

        assert certificate.hex() == vector["certificateDerHex"], vector["name"]
        assert hashlib.sha256(certificate).hexdigest() == vector["certificateDerSha256"]


def test_client_certificate_matches_solana_tls_utils() -> None:
    # Reference: solana-tls-utils 4.4.1 `new_dummy_x509_certificate` for the keypair
    # `solana-keypair` 4.0.1 `Keypair::new_from_array([7; 32])`, as recorded by the Rust tests.
    identity = SwqosIdentity.from_seed(bytes([7]) * 32)

    certificate = client_certificate_der(identity.public_key_bytes)

    assert len(certificate) == 249
    assert (
        hashlib.sha256(certificate).hexdigest()
        == "6b590380ca3c6a2b2fd2f8efa45333e7c36170110615c9e2f0f89b65f1b0416c"
    )


def test_certificate_key_comes_from_the_subject_public_key_info_not_a_lookalike() -> None:
    real = os.urandom(32)
    decoy = os.urandom(32)
    template = client_certificate_der(real)
    # Replace the 11-byte issuer common name with a 44-byte UTF8String that holds the Ed25519
    # SPKI prefix followed by the decoy key.
    issuer_start = 28
    assert template[issuer_start : issuer_start + 2] == bytes([0x30, 0x16])
    common_name = _SPKI_PREFIX + decoy
    issuer = bytes([0x30, 0x37, 0x31, 0x35, 0x30, 0x33, 0x06, 0x03, 0x55, 0x04, 0x03, 0x0C, 0x2C])
    issuer += common_name
    tbs_body = template[6:issuer_start] + issuer + template[issuer_start + 24 : 175]
    body = bytes([0x30, 0x81, len(tbs_body)]) + tbs_body + template[175:]
    certificate = bytes([0x30, 0x82]) + len(body).to_bytes(2, "big") + body

    assert certificate.find(_SPKI_PREFIX) < 0x40, "the decoy must come before the real key"
    assert certificate_public_key(template) == real
    assert certificate_public_key(certificate) == real


def test_certificate_public_key_is_none_for_a_certificate_it_cannot_read() -> None:
    template = client_certificate_der(os.urandom(32))
    other_algorithm = bytearray(template)
    other_algorithm[template.index(bytes([0x03, 0x21, 0x00])) - 1] = 0x71

    assert certificate_public_key(b"") is None
    assert certificate_public_key(template[:-1]) is None
    assert certificate_public_key(template + b"\x00") is None
    assert certificate_public_key(bytes(other_algorithm)) is None


def test_client_certificate_refuses_a_key_that_is_not_32_bytes() -> None:
    with pytest.raises(ValueError):
        client_certificate_der(bytes(31))
