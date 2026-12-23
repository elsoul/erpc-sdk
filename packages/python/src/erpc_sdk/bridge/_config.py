"""The settings of the bridge client: the class, the accepted keys, and the checks."""

from __future__ import annotations

import math
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import TypedDict
from urllib.parse import urlsplit, urlunsplit

import httpx

from ..config._endpoints import _origin_url
from ._errors import BridgeErrorCode, _fail


class MayanSwiftV2LocalBuildConfig(TypedDict, total=False):
    """Optional local-construction endpoint and source-RPC configuration."""

    source_swap_endpoint: str
    ethereum_rpc: object
    solana_rpc: object


@dataclass(frozen=True, repr=False, slots=True)
class MayanSwiftV2BridgeConfig:
    """Configuration for a standalone Mayan Swift v2 client.

    Endpoint and credential validation is performed locally.  A caller-owned
    ``http_client`` is never closed by the bridge client.
    """

    builder_endpoint: str = "https://tx-builder.mayan.finance"
    explorer_endpoint: str = "https://explorer-api.mayan.finance/v3"
    builder_api_key: str | None = None
    allow_unauthenticated_build: bool = False
    minimum_quote_validity_seconds: int = 60
    timeout: int | float = 30
    http_client: httpx.AsyncClient | None = None
    local_build: Mapping[str, object] | None = None

    def __post_init__(self) -> None:
        object.__setattr__(
            self, "builder_endpoint", _normalize_provider_endpoint(self.builder_endpoint)
        )
        object.__setattr__(
            self, "explorer_endpoint", _normalize_provider_endpoint(self.explorer_endpoint)
        )
        object.__setattr__(self, "builder_api_key", _normalize_api_key(self.builder_api_key))
        if not isinstance(self.allow_unauthenticated_build, bool):
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
        if (
            isinstance(self.minimum_quote_validity_seconds, bool)
            or not isinstance(self.minimum_quote_validity_seconds, int)
            or self.minimum_quote_validity_seconds < 0
            or self.minimum_quote_validity_seconds > 300
        ):
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
        if (
            isinstance(self.timeout, bool)
            or not isinstance(self.timeout, (int, float))
            or not math.isfinite(float(self.timeout))
            or float(self.timeout) <= 0
        ):
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
        if self.http_client is not None and not hasattr(self.http_client, "send"):
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
        if self.local_build is not None:
            if not isinstance(self.local_build, Mapping) or any(
                not isinstance(key, str)
                or key
                not in {
                    "source_swap_endpoint",
                    "sourceSwapEndpoint",
                    "ethereum_rpc",
                    "ethereumRpc",
                    "solana_rpc",
                    "solanaRpc",
                }
                for key in self.local_build
            ):
                _fail(BridgeErrorCode.INVALID_ARGUMENT)
            object.__setattr__(self, "local_build", dict(self.local_build))
        object.__setattr__(
            self, "minimum_quote_validity_seconds", self.minimum_quote_validity_seconds
        )
        object.__setattr__(self, "timeout", float(self.timeout))

    def __repr__(self) -> str:
        key = "[REDACTED]" if self.builder_api_key is not None else None
        client = "[configured]" if self.http_client is not None else None
        return (
            "MayanSwiftV2BridgeConfig("
            f"builder_endpoint={_origin_url(self.builder_endpoint)!r}, "
            f"explorer_endpoint={_origin_url(self.explorer_endpoint)!r}, "
            f"builder_api_key={key!r}, "
            f"allow_unauthenticated_build={self.allow_unauthenticated_build!r}, "
            f"minimum_quote_validity_seconds={self.minimum_quote_validity_seconds!r}, "
            f"timeout={self.timeout!r}, http_client={client!r}, "
            f"local_build={'[configured]' if self.local_build is not None else None!r})"
        )


_CONFIG_KEYS = {
    "builder_endpoint",
    "explorer_endpoint",
    "builder_api_key",
    "allow_unauthenticated_build",
    "minimum_quote_validity_seconds",
    "timeout",
    "http_client",
    "builderEndpoint",
    "explorerEndpoint",
    "builderApiKey",
    "allowUnauthenticatedBuild",
    "minimumQuoteValiditySeconds",
    "timeoutMs",
    "httpClient",
    "local_build",
    "localBuild",
}


@dataclass(frozen=True, repr=False, slots=True)
class _NormalizedBridgeConfig:
    builder_endpoint: str
    explorer_endpoint: str
    builder_api_key: str | None
    allow_unauthenticated_build: bool
    minimum_quote_validity_seconds: int
    timeout: float
    http_client: httpx.AsyncClient
    owns_http_client: bool
    local_build: Mapping[str, object] | None


def _normalize_api_key(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or any(
        ord(character) < 0x20 or ord(character) == 0x7F for character in value
    ):
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    if not value:
        return None
    # HTTPX rejects non-ASCII header values.  Reject them before any I/O so
    # the native exception cannot retain the credential in its context.
    if not value.isascii():
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    return value


def _normalize_provider_endpoint(value: object) -> str:
    if not isinstance(value, str) or not value or value.strip() != value:
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    if (
        any(ord(character) < 0x20 or ord(character) == 0x7F for character in value)
        or any(character.isspace() for character in value)
    ):
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    if "://" not in value or re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", value) is None:
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    if "?" in value or "#" in value:
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    parse_failed = False
    try:
        parsed = urlsplit(value)
        port = parsed.port
        hostname_value = parsed.hostname
    except ValueError:
        parse_failed = True
        parsed = urlsplit("https://invalid")
        port = None
        hostname_value = None
    if parse_failed:
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    if not parsed.scheme or not parsed.netloc or not hostname_value:
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    scheme = parsed.scheme.lower()
    hostname = hostname_value.lower()
    if any(character in hostname for character in "%\\/@[]"):
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    if ":" in hostname:
        if not parsed.netloc.startswith("[") or "]" not in parsed.netloc:
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
    elif any(
        not (character.isalnum() or character in ".-_") for character in hostname
    ):
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    if scheme != "https" and not (
        scheme == "http" and hostname in {"localhost", "127.0.0.1", "::1"}
    ):
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    if "@" in parsed.netloc or parsed.username is not None or parsed.password is not None:
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    if parsed.netloc.endswith(":") or (port is not None and (port < 0 or port > 65535)):
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    path = parsed.path.rstrip("/") or "/"
    return urlunsplit((scheme, parsed.netloc, path, "", ""))


def _config_from_value(
    config: MayanSwiftV2BridgeConfig | Mapping[str, object] | None,
    http_client: httpx.AsyncClient | None,
) -> tuple[MayanSwiftV2BridgeConfig, httpx.AsyncClient | None]:
    if config is None:
        normalized = MayanSwiftV2BridgeConfig()
    elif isinstance(config, MayanSwiftV2BridgeConfig):
        normalized = config
    elif isinstance(config, Mapping):
        if any(not isinstance(key, str) or key not in _CONFIG_KEYS for key in config):
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
        source = dict(config)
        aliases = {
            "builderEndpoint": "builder_endpoint",
            "explorerEndpoint": "explorer_endpoint",
            "builderApiKey": "builder_api_key",
            "allowUnauthenticatedBuild": "allow_unauthenticated_build",
            "minimumQuoteValiditySeconds": "minimum_quote_validity_seconds",
            "httpClient": "http_client",
            "localBuild": "local_build",
        }
        for old, new in aliases.items():
            if old in source:
                if new in source:
                    _fail(BridgeErrorCode.INVALID_ARGUMENT)
                source[new] = source.pop(old)
        if "timeoutMs" in source:
            if "timeout" in source:
                _fail(BridgeErrorCode.INVALID_ARGUMENT)
            timeout_ms = source.pop("timeoutMs")
            if (
                isinstance(timeout_ms, bool)
                or not isinstance(timeout_ms, (int, float))
                or not math.isfinite(float(timeout_ms))
                or float(timeout_ms) <= 0
            ):
                _fail(BridgeErrorCode.INVALID_ARGUMENT)
            source["timeout"] = float(timeout_ms) / 1000
        construction_failed = False
        try:
            normalized = MayanSwiftV2BridgeConfig(**source)  # type: ignore[arg-type]
        except TypeError:
            construction_failed = True
        if construction_failed:
            _fail(BridgeErrorCode.INVALID_ARGUMENT)
    else:
        _fail(BridgeErrorCode.INVALID_ARGUMENT)
    selected_client = http_client if http_client is not None else normalized.http_client
    return normalized, selected_client
