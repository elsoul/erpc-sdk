"""What `Swqos.connect` is given, checked before the first connection."""

from __future__ import annotations

import importlib
import ipaddress
import math
import os
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from types import ModuleType

from .._swqos_data import DEFAULT_QUIC_ADDRESSES, SwqosRegion
from ._errors import ConfigErrorKind, SwqosConfigError
from ._identity import SwqosIdentity


@dataclass(frozen=True, slots=True)
class _Target:
    region: SwqosRegion
    host: str
    port: int


def _prepare(
    identity: SwqosIdentity | None,
    identity_env: str | None,
    identity_file: str | os.PathLike[str] | None,
    connect_timeout: float,
    send_timeout: float,
) -> tuple[ModuleType, SwqosIdentity] | SwqosConfigError | TypeError:
    """What `Swqos.connect` checks first, in this order: the identity source, the timeouts, the
    QUIC layer, the identity itself. A failure is returned, not raised, so this frame, which holds
    `identity_env` and `identity_file`, is never on its traceback."""
    provided = [value for value in (identity, identity_env, identity_file) if value is not None]
    if len(provided) > 1:
        return _invalid_option(
            "identity", "pass exactly one of identity, identity_env and identity_file"
        )
    for name, seconds in (("connect_timeout", connect_timeout), ("send_timeout", send_timeout)):
        if not _is_positive_seconds(seconds):
            return _invalid_option(name, "must be a positive, finite number of seconds")
    quic = _load_quic()
    if isinstance(quic, SwqosConfigError):
        return quic
    resolved: SwqosIdentity | SwqosConfigError | TypeError
    if identity_env is not None:
        resolved = SwqosIdentity._from_env(identity_env, "identity_env")
    elif identity_file is not None:
        resolved = SwqosIdentity._from_file(identity_file, "identity_file")
    elif identity is None:
        return SwqosConfigError(ConfigErrorKind.MISSING_IDENTITY)
    elif isinstance(identity, SwqosIdentity):
        resolved = identity
    else:
        return _invalid_option("identity", "must be a SwqosIdentity")
    if isinstance(resolved, Exception):
        return resolved
    return quic, resolved


def _load_quic() -> ModuleType | SwqosConfigError:
    """The QUIC layer, or the error that says how to install it."""
    try:
        return importlib.import_module("._quic", __package__)
    except ImportError:
        pass
    return SwqosConfigError(ConfigErrorKind.QUIC_UNAVAILABLE)


def _invalid_option(option: str, reason: str) -> SwqosConfigError:
    """The one error for an option that is wrong by itself or in combination with another.
    `reason` is fixed text: it never repeats the value, which may be a secret."""
    return SwqosConfigError(ConfigErrorKind.INVALID_OPTION, option=option, reason=reason)


def _is_positive_seconds(value: object) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value > 0
    )


def _candidates(
    regions: Iterable[SwqosRegion] | None,
    nearest: int | None,
    endpoints: Mapping[SwqosRegion, str] | None,
) -> list[SwqosRegion]:
    """The regions to connect, in order."""
    if nearest is not None and (isinstance(nearest, bool) or not isinstance(nearest, int)):
        raise _invalid_option("nearest", "must be an integer")
    if endpoints is not None and not isinstance(endpoints, Mapping):
        raise _invalid_option("endpoints", "must map each region to a `host:port` address")
    try:
        candidates = [SwqosRegion(region) for region in regions] if regions is not None else []
    except (ValueError, TypeError):
        raise _invalid_option(
            "regions", "must be an iterable of regions the SDK knows"
        ) from None
    if not candidates and nearest is not None:
        candidates = list(SwqosRegion)
    if not candidates:
        raise SwqosConfigError(ConfigErrorKind.NO_REGIONS)
    for index, region in enumerate(candidates):
        if region in candidates[:index]:
            raise SwqosConfigError(ConfigErrorKind.DUPLICATE_REGION, region=region)
    if nearest is not None and (nearest < 1 or nearest > len(candidates)):
        raise SwqosConfigError(
            ConfigErrorKind.INVALID_NEAREST, requested=nearest, available=len(candidates)
        )
    return candidates


def _target(region: SwqosRegion, endpoints: Mapping[SwqosRegion, str] | None) -> _Target:
    text = (endpoints or {}).get(region) or DEFAULT_QUIC_ADDRESSES[region]
    if not isinstance(text, str):
        raise _invalid_option("endpoints", "must map each region to a `host:port` address")
    invalid = SwqosConfigError(ConfigErrorKind.INVALID_ADDRESS, region=region, address=text)
    host, _, port = text.rpartition(":")
    bracketed = host.startswith("[") and host.endswith("]")
    try:
        address = ipaddress.ip_address(host[1:-1] if bracketed else host)
    except ValueError:
        raise invalid from None
    if (address.version == 6) != bracketed or not (port.isascii() and port.isdigit()):
        raise invalid
    number = int(port)
    if number > 65535:
        raise invalid
    return _Target(region, str(address), number)
