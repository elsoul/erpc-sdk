"""An option, an identity, or an installation that cannot work."""

from __future__ import annotations

from enum import StrEnum

from ..._swqos_data import SwqosRegion
from ._base import SwqosError, _require


class ConfigErrorKind(StrEnum):
    IDENTITY_ENV_MISSING = "identity_env_missing"
    IDENTITY_FORMAT = "identity_format"
    IDENTITY_MISMATCH = "identity_mismatch"
    IDENTITY_FILE = "identity_file"
    MISSING_IDENTITY = "missing_identity"
    NO_REGIONS = "no_regions"
    DUPLICATE_REGION = "duplicate_region"
    INVALID_NEAREST = "invalid_nearest"
    INVALID_OPTION = "invalid_option"
    INVALID_ADDRESS = "invalid_address"
    QUIC_UNAVAILABLE = "quic_unavailable"
    TRANSPORT = "transport"


_CONFIG_NEEDS: dict[ConfigErrorKind, tuple[str, ...]] = {
    ConfigErrorKind.IDENTITY_FORMAT: ("origin", "problem"),
    ConfigErrorKind.IDENTITY_MISMATCH: ("origin",),
    ConfigErrorKind.IDENTITY_FILE: ("io_kind",),
    ConfigErrorKind.DUPLICATE_REGION: ("region",),
    ConfigErrorKind.INVALID_NEAREST: ("requested", "available"),
    ConfigErrorKind.INVALID_OPTION: ("option", "reason"),
    ConfigErrorKind.INVALID_ADDRESS: ("region", "address"),
    ConfigErrorKind.TRANSPORT: ("detail",),
}

_CONFIG_NEXT_STEPS: dict[ConfigErrorKind, str] = {
    ConfigErrorKind.IDENTITY_ENV_MISSING: (
        "Set the variable to the identity keypair JSON (64 numbers), "
        "or pass the identity with `identity`."
    ),
    ConfigErrorKind.IDENTITY_FORMAT: (
        "Provide the identity as a Solana keypair JSON array of 64 numbers "
        "(seed then public key)."
    ),
    ConfigErrorKind.IDENTITY_MISMATCH: (
        "Use the keypair file exactly as `solana-keygen` wrote it; "
        "the last 32 numbers must be the public key of the first 32."
    ),
    ConfigErrorKind.IDENTITY_FILE: "Check the path and its read permission.",
    ConfigErrorKind.MISSING_IDENTITY: (
        "Pass `identity`, `identity_file`, or `identity_env` to `Swqos.connect`."
    ),
    ConfigErrorKind.NO_REGIONS: (
        "Name regions with `regions` or let the SDK pick with `nearest`."
    ),
    ConfigErrorKind.DUPLICATE_REGION: "List each region once.",
    ConfigErrorKind.INVALID_NEAREST: (
        "Pass a count between 1 and the number of candidate regions."
    ),
    ConfigErrorKind.INVALID_OPTION: (
        "Pass the named option as `Swqos.connect` documents it; "
        "the message never repeats its value."
    ),
    ConfigErrorKind.INVALID_ADDRESS: "Pass the entry address with `endpoints`.",
    ConfigErrorKind.QUIC_UNAVAILABLE: (
        'Install the QUIC client with `pip install "erpc-sdk[swqos]>0.12.0"`.'
    ),
    ConfigErrorKind.TRANSPORT: "Report this as an SDK bug with the message.",
}


class SwqosConfigError(SwqosError):
    """The connect arguments or the identity configuration are invalid."""

    kind: ConfigErrorKind
    origin: str | None
    problem: str | None
    io_kind: str | None
    region: SwqosRegion | None
    requested: int | None
    available: int | None
    option: str | None
    reason: str | None
    address: str | None
    detail: str | None
    via: str | None
    path_like: bool

    def __init__(
        self,
        kind: ConfigErrorKind,
        *,
        origin: str | None = None,
        problem: str | None = None,
        io_kind: str | None = None,
        region: SwqosRegion | None = None,
        requested: int | None = None,
        available: int | None = None,
        option: str | None = None,
        reason: str | None = None,
        address: str | None = None,
        detail: str | None = None,
        via: str | None = None,
        path_like: bool = False,
    ) -> None:
        self.kind = kind
        self.origin = origin
        self.problem = problem
        self.io_kind = io_kind
        self.region = region
        self.requested = requested
        self.available = available
        self.option = option
        self.reason = reason
        self.address = address
        self.detail = detail
        self.via = via
        self.path_like = path_like
        _require(kind, _CONFIG_NEEDS.get(kind, ()), self.__dict__)
        super().__init__()

    def _describe(self) -> str:
        match self.kind:
            case ConfigErrorKind.IDENTITY_ENV_MISSING:
                return (
                    "the identity environment variable passed to "
                    f"{self.via or 'from_env'} is not set"
                )
            case ConfigErrorKind.IDENTITY_FORMAT:
                return f"the identity from {self.origin} is not a Solana keypair: {self.problem}"
            case ConfigErrorKind.IDENTITY_MISMATCH:
                return (
                    f"the identity from {self.origin} has a public key that does not match its seed"
                )
            case ConfigErrorKind.IDENTITY_FILE:
                return (
                    f"the identity file passed to {self.via or 'from_file'} "
                    f"could not be read ({self.io_kind})"
                )
            case ConfigErrorKind.MISSING_IDENTITY:
                return "no identity was configured"
            case ConfigErrorKind.NO_REGIONS:
                return "no region was selected"
            case ConfigErrorKind.DUPLICATE_REGION:
                return f"region {self.region} is listed more than once"
            case ConfigErrorKind.INVALID_NEAREST:
                return (
                    f"nearest({self.requested}) needs between 1 and "
                    f"{self.available} candidate regions"
                )
            case ConfigErrorKind.INVALID_OPTION:
                return f"the option {self.option} is invalid: {self.reason}"
            case ConfigErrorKind.INVALID_ADDRESS:
                return (
                    f"the address {self.address} for region {self.region} is not a socket address"
                )
            case ConfigErrorKind.QUIC_UNAVAILABLE:
                return "the QUIC client libraries are not installed"
            case ConfigErrorKind.TRANSPORT:
                return f"the QUIC client could not be configured: {self.detail}"

    def next_step(self) -> str:
        if self.kind is ConfigErrorKind.IDENTITY_FORMAT and self.path_like:
            # The variable held what looks like a path; neither the path nor the variable name
            # is repeated.
            reader = (
                "pass the path with `identity_file`"
                if self.via == "identity_env"
                else "read the file with `SwqosIdentity.from_file`"
            )
            return (
                "The variable holds a path, not the keypair JSON: "
                f"{reader}, or set the variable to the file's contents "
                'with `export NAME="$(cat <path>)"`.'
            )
        return _CONFIG_NEXT_STEPS[self.kind]
