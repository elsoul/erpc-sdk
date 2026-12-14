"""A failed identity leaves no secret in the frames of the error's traceback.

Error reporters print the local variables of every frame in `error.__traceback__`
(`traceback` with `capture_locals=True`, Sentry's `include_local_variables`, rich's
`show_locals`, `pytest -l`), so a key, a path or a variable name that a frame of the SDK
still holds reaches them even when the error's message is clean.
"""

from __future__ import annotations

import inspect
import json
import traceback
from collections.abc import Callable
from functools import partial
from pathlib import Path
from types import FrameType

import pytest

from erpc_sdk.swqos import (
    ConfigErrorKind,
    Swqos,
    SwqosConfigError,
    SwqosIdentity,
    SwqosRegion,
    _quic,
)

_SEED = bytes(range(200, 232))
_HEAD = _SEED[:8]
_OTHER_PUBLIC_KEY = bytes(range(32))
_ENV = "ERPC_SDK_TEST_TRACEBACK_IDENTITY"
_PATH_LIKE = "/erpc-sdk-test-traceback-keypair.json"

_JSON_CASES = ("public-half-mismatch", "65-numbers", "trailing-comma", "out-of-range")
_ENV_CASES = ("unset", "secret-as-name", "name-not-str", "holds-a-path")
_FILE_CASES = ("missing", "directory", "not-utf8", "secret-as-path", "path-not-pathlike")
_ROWS = [
    ("from_seed", "31-bytes"),
    ("from_seed", "hex-str"),
    ("from_keypair_bytes", "public-half-mismatch"),
    ("from_keypair_bytes", "63-bytes"),
    ("from_keypair_bytes", "json-str"),
    *[("from_json", case) for case in (*_JSON_CASES, "bytes-not-str")],
    *[
        (entry, case)
        for entry in ("from_env", "connect(identity_env)")
        for case in (*_JSON_CASES, *_ENV_CASES)
    ],
    *[
        (entry, case)
        for entry in ("from_file", "connect(identity_file)")
        for case in (*_JSON_CASES, *_FILE_CASES)
    ],
    ("connect(identity_env)", "valid-then-no-regions"),
    ("connect(identity_file)", "valid-then-no-regions"),
    ("connect(identity)", "secret-as-identity"),
    ("connect(two sources)", "env-and-file"),
]


def _keypair_json(case: str) -> str:
    public_key = SwqosIdentity.from_seed(_SEED).public_key_bytes
    match case:
        case "valid":
            return json.dumps([*_SEED, *public_key])
        case "public-half-mismatch":
            return json.dumps([*_SEED, *_OTHER_PUBLIC_KEY])
        case "65-numbers":
            return json.dumps([*_SEED, *public_key, 1])
        case "trailing-comma":
            return json.dumps([*_SEED, *public_key])[:-1] + ",]"
        case "out-of-range":
            return json.dumps([*_SEED, *public_key[:-1], 256])
    raise AssertionError(case)


def _env_argument(case: str, monkeypatch: pytest.MonkeyPatch) -> tuple[object, list[str]]:
    """What is passed as the variable name, and the words a traceback must not show."""
    match case:
        case "unset":
            monkeypatch.delenv(_ENV, raising=False)
            return _ENV, [_ENV]
        case "secret-as-name":
            return _keypair_json("valid"), []
        case "name-not-str":
            return _keypair_json("valid").encode(), []
        case "holds-a-path":
            monkeypatch.setenv(_ENV, _PATH_LIKE)
            return _ENV, [_ENV, _PATH_LIKE]
        case "valid-then-no-regions":
            monkeypatch.setenv(_ENV, _keypair_json("valid"))
        case _:
            monkeypatch.setenv(_ENV, _keypair_json(case))
    return _ENV, [_ENV]


def _file_argument(case: str, tmp_path: Path) -> tuple[object, list[str]]:
    """What is passed as the path, and the words a traceback must not show."""
    path = tmp_path / "swqos-test-traceback-keypair.json"
    match case:
        case "missing":
            pass
        case "directory":
            path.mkdir()
        case "not-utf8":
            path.write_bytes(b"\xff\xfe" + _keypair_json("valid").encode())
        case "secret-as-path":
            return _keypair_json("valid"), []
        case "path-not-pathlike":
            return bytearray(_keypair_json("valid").encode()), []
        case "valid-then-no-regions":
            path.write_text(_keypair_json("valid"))
        case _:
            path.write_text(_keypair_json(case))
    return path, [str(path)]


def _prepare(
    entry: str, case: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[Callable[[], object], list[str]]:
    """One call of the SDK that fails, and the words (a path, a variable name) it is given."""
    regions = [] if case == "valid-then-no-regions" else [SwqosRegion.LONDON]
    match entry:
        case "from_seed":
            seed = _SEED[:31] if case == "31-bytes" else _SEED.hex()
            return partial(SwqosIdentity.from_seed, seed), []
        case "from_keypair_bytes":
            keypair: object = {
                "public-half-mismatch": _SEED + _OTHER_PUBLIC_KEY,
                "63-bytes": (_SEED + _OTHER_PUBLIC_KEY)[:63],
                "json-str": _keypair_json("valid"),
            }[case]
            return partial(SwqosIdentity.from_keypair_bytes, keypair), []
        case "from_json":
            text: str | bytes = _keypair_json("valid" if case == "bytes-not-str" else case)
            if case == "bytes-not-str":
                text = text.encode()
            return partial(SwqosIdentity.from_json, text), []
        case "from_env":
            name, words = _env_argument(case, monkeypatch)
            return partial(SwqosIdentity.from_env, name), words
        case "from_file":
            path, words = _file_argument(case, tmp_path)
            return partial(SwqosIdentity.from_file, path), words
        case "connect(identity_env)":
            name, words = _env_argument(case, monkeypatch)
            return partial(Swqos.connect, identity_env=name, regions=regions), words
        case "connect(identity_file)":
            path, words = _file_argument(case, tmp_path)
            return partial(Swqos.connect, identity_file=path, regions=regions), words
        case "connect(identity)":
            return partial(Swqos.connect, identity=_keypair_json("valid"), regions=regions), []
        case "connect(two sources)":
            name, env_words = _env_argument("valid-then-no-regions", monkeypatch)
            path, file_words = _file_argument("valid-then-no-regions", tmp_path)
            return (
                partial(Swqos.connect, identity_env=name, identity_file=path, regions=regions),
                [*env_words, *file_words],
            )
    raise AssertionError(entry)


def _needles(words: list[str]) -> list[str]:
    """The first 8 seed bytes in each form a frame or its rendering could hold them, and the
    words."""
    return [
        ", ".join(str(byte) for byte in _HEAD),
        ",".join(str(byte) for byte in _HEAD),
        repr(_HEAD)[2:-1],
        _HEAD.hex(),
        _HEAD.hex().upper(),
        *words,
    ]


def _belongs_to(frame: FrameType, package: str) -> bool:
    name = frame.f_globals.get("__name__", "")
    return name == package or name.startswith(f"{package}.")


def _leaks(error: BaseException, needles: list[str], package: str = "erpc_sdk") -> list[str]:
    """Where `needles` show in the traceback of `error` from its first frame of `package` down:
    in a frame's locals, or in what `traceback` prints when it captures them."""
    node = error.__traceback__
    while node is not None and not _belongs_to(node.tb_frame, package):
        node = node.tb_next
    assert node is not None, f"no frame of {package} in the traceback"
    shown = "".join(
        traceback.TracebackException(type(error), error, node, capture_locals=True).format()
    )
    found = ["traceback.format"] if any(needle in shown for needle in needles) else []
    while node is not None:
        for name, value in node.tb_frame.f_locals.items():
            held = bytes(value) if isinstance(value, bytes | bytearray | memoryview) else b""
            if _HEAD in held or any(needle in repr(value) for needle in needles):
                found.append(f"{node.tb_frame.f_code.co_name}:{name}")
        node = node.tb_next
    return found


@pytest.mark.parametrize(("entry", "case"), _ROWS, ids=[f"{entry}-{case}" for entry, case in _ROWS])
async def test_a_failed_identity_leaves_no_secret_in_the_frames_of_its_traceback(
    entry: str, case: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    call, words = _prepare(entry, case, tmp_path, monkeypatch)

    with pytest.raises((SwqosConfigError, TypeError)) as caught:
        outcome = call()
        if inspect.isawaitable(outcome):
            await outcome

    error = caught.value
    assert error.__cause__ is None
    assert error.__context__ is None
    assert _leaks(error, _needles(words)) == []


def test_the_traceback_check_finds_a_secret_that_a_frame_holds() -> None:
    def holder(text: str) -> None:
        held = text
        raise ValueError(f"fails {len(held)}")

    with pytest.raises(ValueError) as caught:
        holder(", ".join(str(byte) for byte in _HEAD))

    # Not inside the `assert`: pytest's rewrite keeps the needles in this frame's locals.
    found = _leaks(caught.value, _needles([]), package=holder.__module__)
    assert found == ["traceback.format", "holder:text", "holder:held"]


def test_a_certificate_key_the_library_refuses_leaves_no_secret_and_no_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Refusing:
        @staticmethod
        def from_private_bytes(data: bytes) -> None:
            raise ValueError(f"cannot load {data!r}")

    monkeypatch.setattr(_quic, "Ed25519PrivateKey", Refusing)

    with pytest.raises(SwqosConfigError) as caught:
        _quic.client_tls(SwqosIdentity.from_seed(_SEED))

    error = caught.value
    assert error.kind is ConfigErrorKind.TRANSPORT
    assert error.__cause__ is None
    assert error.__context__ is None
    assert _leaks(error, _needles([])) == []
