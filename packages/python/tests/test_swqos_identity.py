from __future__ import annotations

import base64
import copy
import json
import os
import pickle
from pathlib import Path

import pytest

from erpc_sdk.swqos import (
    ConfigErrorKind,
    SwqosConfigError,
    SwqosError,
    SwqosIdentity,
)

_BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
_MISSING_ENV = "ERPC_SDK_SWQOS_TEST_IDENTITY_THAT_IS_NOT_SET"

# RFC 8032 section 7.1, tests 1 and 2: Ed25519 seed and the public key it derives.
_RFC8032 = [
    (
        "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
        "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
    ),
    (
        "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
        "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
    ),
]


def _base58(data: bytes) -> str:
    number = int.from_bytes(data, "big")
    out = ""
    while number:
        number, remainder = divmod(number, 58)
        out = _BASE58[remainder] + out
    return "1" * (len(data) - len(data.lstrip(b"\0"))) + out


def _unbase58(text: str) -> bytes:
    number = 0
    for character in text:
        number = number * 58 + _BASE58.index(character)
    return number.to_bytes(32, "big")


def _keypair_json(seed: bytes, public_key: bytes) -> str:
    return json.dumps(list(seed + public_key))


def _new_identity() -> tuple[bytes, SwqosIdentity]:
    seed = os.urandom(32)
    return seed, SwqosIdentity.from_seed(seed)


@pytest.mark.parametrize(("seed_hex", "public_hex"), _RFC8032)
def test_from_seed_derives_the_rfc8032_public_key(seed_hex: str, public_hex: str) -> None:
    identity = SwqosIdentity.from_seed(bytes.fromhex(seed_hex))

    assert identity.public_key_bytes.hex() == public_hex
    assert _unbase58(identity.public_key) == bytes.fromhex(public_hex)


def test_identity_accepts_the_seed_keypair_bytes_and_json_forms() -> None:
    seed, identity = _new_identity()
    public_key = identity.public_key_bytes

    parsed = [
        SwqosIdentity.from_keypair_bytes(seed + public_key),
        SwqosIdentity.from_keypair_bytes(bytearray(seed + public_key)),
        SwqosIdentity.from_json(_keypair_json(seed, public_key)),
        SwqosIdentity.from_json(f"  \n{_keypair_json(seed, public_key)}\n"),
    ]

    assert [item.public_key for item in parsed] == [identity.public_key] * len(parsed)


def test_identity_rejects_a_keypair_whose_public_half_does_not_match_its_seed() -> None:
    seed, _ = _new_identity()
    _, other = _new_identity()

    for build in (
        lambda: SwqosIdentity.from_keypair_bytes(seed + other.public_key_bytes),
        lambda: SwqosIdentity.from_json(_keypair_json(seed, other.public_key_bytes)),
    ):
        with pytest.raises(SwqosConfigError) as caught:
            build()
        assert caught.value.kind is ConfigErrorKind.IDENTITY_MISMATCH


@pytest.mark.parametrize(
    "text",
    [
        "",
        "{}",
        "[1, 2",
        "[]",
        json.dumps([1] * 63),
        json.dumps([1] * 65),
        json.dumps([256] + [0] * 63),
        json.dumps([-1] + [0] * 63),
        json.dumps([1.0] * 64),
        json.dumps([True] * 64),
        json.dumps(["1"] * 64),
        json.dumps([1] * 63 + [None]),
        "﻿" + json.dumps([1] * 64),
    ],
)
def test_identity_rejects_input_that_is_not_a_64_number_keypair_array(text: str) -> None:
    with pytest.raises(SwqosConfigError) as caught:
        SwqosIdentity.from_json(text)

    assert caught.value.kind is ConfigErrorKind.IDENTITY_FORMAT


def test_identity_rejects_keypair_bytes_of_the_wrong_length() -> None:
    with pytest.raises(SwqosConfigError) as caught:
        SwqosIdentity.from_keypair_bytes(bytes(63))
    assert caught.value.kind is ConfigErrorKind.IDENTITY_FORMAT

    with pytest.raises(SwqosConfigError) as caught:
        SwqosIdentity.from_seed(bytes(31))
    assert caught.value.kind is ConfigErrorKind.IDENTITY_FORMAT


def test_identity_reads_a_solana_keypair_file_and_environment_variable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    seed, identity = _new_identity()
    keypair = _keypair_json(seed, identity.public_key_bytes)
    path = tmp_path / "id.json"
    path.write_text(keypair)
    monkeypatch.setenv("ERPC_SDK_SWQOS_TEST_IDENTITY", keypair)
    monkeypatch.delenv(_MISSING_ENV, raising=False)

    assert SwqosIdentity.from_file(path).public_key == identity.public_key
    assert SwqosIdentity.from_file(str(path)).public_key == identity.public_key
    assert SwqosIdentity.from_env("ERPC_SDK_SWQOS_TEST_IDENTITY").public_key == identity.public_key
    with pytest.raises(SwqosConfigError) as missing_env:
        SwqosIdentity.from_env(_MISSING_ENV)
    assert missing_env.value.kind is ConfigErrorKind.IDENTITY_ENV_MISSING
    with pytest.raises(SwqosConfigError) as missing_file:
        SwqosIdentity.from_file(tmp_path / "absent.json")
    assert missing_file.value.kind is ConfigErrorKind.IDENTITY_FILE


def test_identity_output_and_errors_never_contain_the_secret(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    seed, identity = _new_identity()
    public_key = identity.public_key_bytes
    keypair = seed + public_key
    keypair_json = _keypair_json(seed, public_key)
    secrets = [
        seed.hex(),
        seed.hex().upper(),
        _base58(seed),
        _base58(keypair),
        keypair_json,
        ",".join(str(byte) for byte in seed),
        "".join(str(byte) for byte in seed),
        str(list(seed)),
        repr(seed),
        base64.b64encode(seed).decode(),
        base64.b64encode(keypair).decode(),
        base64.urlsafe_b64encode(keypair).decode(),
    ]

    rendered = [repr(identity), str(identity), f"{identity}", f"{identity!r}"]
    _, other = _new_identity()
    with pytest.raises(SwqosConfigError) as mismatch:
        SwqosIdentity.from_json(_keypair_json(seed, other.public_key_bytes))
    errors = [mismatch.value]

    # Whatever is passed as the variable name or the file path, a key in any encoding or a plain
    # name and path, is not repeated.
    monkeypatch.chdir(tmp_path)
    misused = [
        keypair_json,
        seed.hex().upper(),
        _base58(keypair),
        base64.b64encode(keypair).decode(),
        f"0x{seed.hex()}",
        f"SWQOS_IDENTITY={keypair_json}",
        f'{{"secretKey": {keypair_json}}}',
        _MISSING_ENV,
        "missing-swqos-identity.json",
    ]
    directory = tmp_path / "is-a-directory"
    directory.mkdir()
    (tmp_path / "not-utf8.json").write_bytes(b"\xff\xfe" + keypair_json.encode())
    for passed in misused:
        for build in (SwqosIdentity.from_env, SwqosIdentity.from_file):
            with pytest.raises(SwqosConfigError) as caught:
                build(passed)
            assert passed not in str(caught.value)
            errors.append(caught.value)
    for passed in (str(directory), "not-utf8.json"):
        with pytest.raises(SwqosConfigError) as caught:
            SwqosIdentity.from_file(passed)
        assert passed not in str(caught.value)
        errors.append(caught.value)
    for error in errors:
        assert isinstance(error, SwqosError)
        assert error.__cause__ is None
        assert error.__context__ is None
        rendered += [str(error), repr(error), repr(error.args), repr(vars(error))]

    for text in rendered:
        for secret in secrets:
            assert secret not in text, text
    assert repr(identity) == f"SwqosIdentity(public_key={identity.public_key!r})"


def test_identity_cannot_be_pickled_and_has_no_dict_to_display() -> None:
    seed, identity = _new_identity()
    secrets = [seed.hex(), _base58(seed), repr(seed), str(list(seed))]

    for protocol in range(pickle.HIGHEST_PROTOCOL + 1):
        with pytest.raises(TypeError) as caught:
            pickle.dumps(identity, protocol)
        assert not any(secret in str(caught.value) for secret in secrets)
    # `object.__getstate__` (Python 3.11) and `__reduce_ex__` are callable without `pickle`.
    for direct in (identity.__getstate__, lambda: identity.__reduce_ex__(pickle.HIGHEST_PROTOCOL)):
        with pytest.raises(TypeError) as caught:
            direct()
        assert not any(secret in str(caught.value) for secret in secrets)
    assert not hasattr(identity, "__dict__")
    with pytest.raises(TypeError):
        vars(identity)
    for duplicate in (copy.copy(identity), copy.deepcopy(identity), copy.deepcopy([identity])[0]):
        assert duplicate.public_key == identity.public_key
        assert not any(secret in repr(duplicate) for secret in secrets)
    with pytest.raises(TypeError):
        SwqosIdentity(seed)  # type: ignore[call-arg]
