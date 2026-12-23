"""The QUIC authentication identity (an Ed25519 key registered for SWQoS Premium)."""

from __future__ import annotations

import hmac
import json
import os
from typing import Final, NoReturn, final

from Crypto.PublicKey import ECC

from ..bridge._wire import _base58_encode
from ._errors import ConfigErrorKind, SwqosConfigError

_KEYPAIR_BYTES: Final = 64
_SEED_BYTES: Final = 32
# A Solana keypair file is a few hundred bytes; reading is bounded well above that.
_MAX_FILE_BYTES: Final = 65536


@final
class SwqosIdentity:
    """The Ed25519 key that authenticates QUIC connections to SWQoS Premium.

    This is a connection credential only: it is never used to sign
    transactions. `repr` and `str` show only the public key, pickling is
    refused, there is no `__dict__`, and the errors the constructors raise
    never carry the key, the file path, or the variable name.

    Python `bytes` and `str` cannot be wiped, so the secret half stays in
    memory until the interpreter frees it.
    """

    __slots__ = ("_public_key", "_seed")

    _seed: bytes
    _public_key: bytes

    def __init__(self, *args: object, **kwargs: object) -> None:
        raise TypeError(
            "build a SwqosIdentity with from_seed, from_keypair_bytes, from_json, "
            "from_env or from_file"
        )

    @classmethod
    def _create(cls, seed: bytes) -> SwqosIdentity:
        identity = object.__new__(cls)
        identity._seed = seed
        identity._public_key = _public_key_from_seed(seed)
        return identity

    # The entry points raise a failure themselves, after `del` of the argument that may hold a
    # key, a path or a variable name; the helpers return it. Pinned by
    # `tests/test_swqos_identity_traceback.py`.

    @classmethod
    def from_seed(cls, seed: bytes | bytearray | memoryview) -> SwqosIdentity:
        """Builds the identity from a 32-byte Ed25519 seed."""
        built: SwqosIdentity | SwqosConfigError | TypeError
        if isinstance(seed, (bytes, bytearray, memoryview)):
            built = cls._from_seed(bytes(seed))
        else:
            built = TypeError("seed must be bytes-like")
        del seed
        if isinstance(built, Exception):
            raise built
        return built

    @classmethod
    def from_keypair_bytes(cls, keypair: bytes | bytearray | memoryview) -> SwqosIdentity:
        """Builds the identity from the 64-byte Solana keypair layout (seed then public key).

        The public half must match the seed.
        """
        built: SwqosIdentity | SwqosConfigError | TypeError
        if isinstance(keypair, (bytes, bytearray, memoryview)):
            built = cls._from_keypair(bytes(keypair), "keypair bytes")
        else:
            built = TypeError("keypair must be bytes-like")
        del keypair
        if isinstance(built, Exception):
            raise built
        return built

    @classmethod
    def from_json(cls, keypair_json: str) -> SwqosIdentity:
        """Parses a Solana keypair JSON array of 64 numbers (the `solana-keygen` file format)."""
        built: SwqosIdentity | SwqosConfigError | TypeError
        if isinstance(keypair_json, str):
            built = cls._from_json(keypair_json, "keypair JSON")
        else:
            built = TypeError("keypair_json must be str")
        del keypair_json
        if isinstance(built, Exception):
            raise built
        return built

    @classmethod
    def from_env(cls, name: str) -> SwqosIdentity:
        """Reads a Solana keypair JSON array from the environment variable `name`.

        Errors never repeat `name`, so a key passed in its place is not shown.
        """
        built = cls._from_env(name, "from_env")
        del name
        if isinstance(built, Exception):
            raise built
        return built

    @classmethod
    def from_file(cls, path: str | os.PathLike[str]) -> SwqosIdentity:
        """Reads a Solana keypair JSON file.

        Errors never repeat the path, so a key passed in its place is not shown.
        """
        built = cls._from_file(path, "from_file")
        del path
        if isinstance(built, Exception):
            raise built
        return built

    @classmethod
    def _from_seed(cls, seed: bytes) -> SwqosIdentity | SwqosConfigError:
        if len(seed) != _SEED_BYTES:
            return SwqosConfigError(
                ConfigErrorKind.IDENTITY_FORMAT,
                origin="seed",
                problem=f"expected {_SEED_BYTES} bytes, found {len(seed)}",
            )
        return cls._create(seed)

    @classmethod
    def _from_env(cls, name: str, via: str) -> SwqosIdentity | SwqosConfigError | TypeError:
        # `via` is the name the caller used (`from_env`, or `identity_env` of `Swqos.connect`),
        # so an error names the entry point the user wrote.
        if not isinstance(name, str):
            return TypeError("name must be str")
        try:
            value = os.environ.get(name)
        except ValueError:
            value = None
        if value is None:
            return SwqosConfigError(ConfigErrorKind.IDENTITY_ENV_MISSING, via=via)
        return cls._from_json(
            value, f"the environment variable passed to {via}", via=via, from_env=True
        )

    @classmethod
    def _from_file(
        cls, path: str | os.PathLike[str], via: str
    ) -> SwqosIdentity | SwqosConfigError | TypeError:
        location: str | bytes | None = None
        try:
            location = os.fspath(path)
        except TypeError:
            pass
        if location is None:
            return TypeError("path must be a str or an os.PathLike")
        failure: str | None = None
        contents = ""
        try:
            with open(location, "rb") as handle:
                contents = handle.read(_MAX_FILE_BYTES).decode("utf-8")
        except (OSError, ValueError) as error:
            failure = type(error).__name__
        if failure is not None:
            # Returned, not raised in the `except` block, so the OSError, which names the
            # path, is not attached to the error as its context.
            return SwqosConfigError(ConfigErrorKind.IDENTITY_FILE, io_kind=failure, via=via)
        return cls._from_json(contents, f"the file passed to {via}", via=via)

    @property
    def public_key(self) -> str:
        """The public key in base58."""
        return _base58_encode(self._public_key)

    @property
    def public_key_bytes(self) -> bytes:
        """The raw 32-byte public key."""
        return self._public_key

    def _seed_bytes(self) -> bytes:
        """The 32-byte seed, for the QUIC layer's TLS private key only."""
        return self._seed

    @classmethod
    def _from_keypair(cls, keypair: bytes, origin: str) -> SwqosIdentity | SwqosConfigError:
        if len(keypair) != _KEYPAIR_BYTES:
            return SwqosConfigError(
                ConfigErrorKind.IDENTITY_FORMAT,
                origin=origin,
                problem=f"expected {_KEYPAIR_BYTES} bytes, found {len(keypair)}",
            )
        identity = cls._create(keypair[:_SEED_BYTES])
        if not hmac.compare_digest(identity._public_key, keypair[_SEED_BYTES:]):
            return SwqosConfigError(ConfigErrorKind.IDENTITY_MISMATCH, origin=origin)
        return identity

    @classmethod
    def _from_json(
        cls, text: str, origin: str, via: str | None = None, from_env: bool = False
    ) -> SwqosIdentity | SwqosConfigError:
        def bad(problem: str, path_like: bool = False) -> SwqosConfigError:
            return SwqosConfigError(
                ConfigErrorKind.IDENTITY_FORMAT,
                origin=origin,
                problem=problem,
                via=via,
                path_like=path_like,
            )

        try:
            parsed: object = json.loads(text)
        except (ValueError, RecursionError):
            parsed = None
        if not isinstance(parsed, list):
            return bad(
                "expected a JSON array of 64 numbers",
                path_like=from_env and text.lstrip().startswith(("/", "~")),
            )
        numbers = bytearray()
        for element in parsed:
            if len(numbers) >= _KEYPAIR_BYTES:
                return bad("expected 64 numbers, found more")
            if type(element) is not int or not 0 <= element <= 255:
                return bad("every element must be a number from 0 to 255")
            numbers.append(element)
        if len(numbers) != _KEYPAIR_BYTES:
            return bad(f"expected 64 numbers, found {len(numbers)}")
        return cls._from_keypair(bytes(numbers), origin)

    def __repr__(self) -> str:
        return f"SwqosIdentity(public_key={self.public_key!r})"

    def __str__(self) -> str:
        return self.public_key

    def __reduce__(self) -> NoReturn:
        raise TypeError("a SwqosIdentity holds a secret key and cannot be pickled")

    # Python 3.11 added `object.__getstate__`, which returns the slots' values (the seed).
    def __getstate__(self) -> NoReturn:
        raise TypeError("a SwqosIdentity holds a secret key and cannot be pickled")

    # The object is immutable, so sharing it is the same as copying it, and
    # neither goes through `__reduce__`.
    def __copy__(self) -> SwqosIdentity:
        return self

    def __deepcopy__(self, memo: dict[int, object]) -> SwqosIdentity:
        return self


def _public_key_from_seed(seed: bytes) -> bytes:
    # pycryptodome's stub types `seed` as str | int although it takes the 32 seed bytes.
    key = ECC.construct(curve="Ed25519", seed=seed)  # type: ignore[arg-type]
    raw = key.public_key().export_key(format="raw")
    if not isinstance(raw, bytes):  # pragma: no cover - pycryptodome returns bytes for "raw"
        raise TypeError("unexpected public key encoding")
    return raw
