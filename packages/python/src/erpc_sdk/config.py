"""Configuration and URL handling."""

from __future__ import annotations

import base64
from collections.abc import Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from urllib.parse import SplitResult, quote, unquote, unquote_plus, urlencode, urlsplit, urlunsplit

from ._rpc_network_contract_data import RPC_NETWORK_CONTRACT as _RPC_NETWORK_CONTRACT
from .errors import UNBOUNDED_VARIANT_LENGTH, ErpcConfigError

DEFAULT_ENDPOINT = "https://edge.erpc.global"
DEFAULT_AVALANCHE_ENDPOINT = "https://ava-rpc.erpc.global"
DEFAULT_ACCOUNT_ENDPOINT = "https://solana-rpc.erpc.global"
DEFAULT_USER_ENDPOINT = "https://user-api.erpc.global"
DEFAULT_TIMEOUT = 30.0


def _generated_public_default(client_contract_id: str) -> str:
    """Read one public hosted spelling from the private generated projection."""
    clients = _RPC_NETWORK_CONTRACT.get("clientContracts")
    if not isinstance(clients, list):
        raise RuntimeError("generated RPC contract has no client contracts")
    client = next(
        (
            candidate
            for candidate in clients
            if isinstance(candidate, dict)
            and candidate.get("clientContractId") == client_contract_id
        ),
        None,
    )
    if not isinstance(client, dict):
        raise RuntimeError(f"missing generated RPC client contract: {client_contract_id}")
    modes = client.get("endpointModes")
    if not isinstance(modes, list):
        raise RuntimeError(f"missing generated endpoint modes: {client_contract_id}")
    hosted = next(
        (
            candidate
            for candidate in modes
            if isinstance(candidate, dict) and candidate.get("mode") == "hosted"
        ),
        None,
    )
    value = hosted.get("publicDefault") if isinstance(hosted, dict) else None
    if not isinstance(value, str) or not value:
        raise RuntimeError(f"missing generated public endpoint: {client_contract_id}")
    return value


DEFAULT_BASE_ENDPOINT = _generated_public_default("client-base-rpc")
DEFAULT_ARBITRUM_ENDPOINT = _generated_public_default("client-arbitrum-rpc")
DEFAULT_POLYGON_ENDPOINT = _generated_public_default("client-polygon-rpc")
DEFAULT_BSC_ENDPOINT = _generated_public_default("client-bsc-rpc")
DEFAULT_OPTIMISM_ENDPOINT = _generated_public_default("client-optimism-rpc")
DEFAULT_KAIA_ENDPOINT = _generated_public_default("client-kaia-rpc")
DEFAULT_SONEIUM_ENDPOINT = _generated_public_default("client-soneium-rpc")
DEFAULT_MONAD_ENDPOINT = _generated_public_default("client-monad-rpc")
DEFAULT_HYPERLIQUID_ENDPOINT = _generated_public_default("client-hyperliquid-rpc")
DEFAULT_ARC_ENDPOINT = _generated_public_default("client-arc-rpc")
DEFAULT_ROBINHOOD_ENDPOINT = _generated_public_default("client-robinhood-rpc")
DEFAULT_NEAR_ENDPOINT = _generated_public_default("client-near-rpc")
DEFAULT_TRON_ENDPOINT = _generated_public_default("client-tron-rpc")
DEFAULT_SUI_ENDPOINT = _generated_public_default("client-sui-grpc")


def _split_url(value: str) -> SplitResult | None:
    """Split a URL, or return None: the parser's error quotes a part of the value."""
    with suppress(ValueError):
        parsed = urlsplit(value)
        _ = parsed.port
        return parsed
    return None


def _direct_url(value: object, *, websocket: bool) -> str:
    """Validate a direct endpoint while preserving its exact request target."""
    if not isinstance(value, str):
        raise ErpcConfigError("direct endpoint must be an absolute URL")
    value = value.strip()
    # Require the explicit authority delimiter so parsers cannot disagree on
    # opaque or schemeless URL forms.
    separator = value.find("://")
    if separator <= 0 or value[:separator].lower() not in (
        ("ws", "wss") if websocket else ("http", "https")
    ):
        raise ErpcConfigError("direct endpoint must be an absolute URL")
    # Fragments are never part of an HTTP request target.  Check the literal
    # delimiter before parsing so an empty fragment is rejected as well.
    if "#" in value:
        raise ErpcConfigError("direct endpoint must not contain a fragment")
    parsed = _split_url(value)
    if parsed is None or not parsed.scheme or not parsed.netloc or not parsed.hostname:
        raise ErpcConfigError("direct endpoint must be an absolute URL")
    if parsed.scheme.lower() not in (("ws", "wss") if websocket else ("http", "https")):
        message = (
            "direct endpoint must use HTTP(S)"
            if not websocket
            else "direct endpoint must use WS(S)"
        )
        raise ErpcConfigError(message)
    # urlsplit exposes userinfo through username/password, but checking the
    # authority itself also catches an empty `@` prefix.
    if "@" in parsed.netloc or parsed.username is not None or parsed.password is not None:
        raise ErpcConfigError("direct endpoint must not contain userinfo")
    return value


def _origin_url(value: str) -> str:
    """Return only the origin: a path can hold a credential as well as a query."""
    parsed = urlsplit(value)
    return urlunsplit((parsed.scheme, parsed.netloc.rpartition("@")[2], "/", "", ""))


def direct_endpoint_redactions(endpoint: RpcEndpointConfig) -> tuple[str, ...]:
    """Collect direct path, query and scoped-header values for SDK error redaction."""
    values: list[str] = []
    for url in (endpoint.http_url, endpoint.websocket_url):
        if url is None:
            continue
        parsed = urlsplit(url)
        for component in parsed.path.split("/"):
            if component:
                values.extend((component, unquote(component)))
        # Keep both raw query components (for already encoded values) and
        # decoded values (for native JSON-RPC error data).
        for component in parsed.query.split("&"):
            raw_value = component.split("=", 1)[1] if "=" in component else component
            if raw_value:
                values.extend((raw_value, unquote_plus(raw_value)))
    values.extend(header_redactions(endpoint.headers))
    # Preserve order for deterministic diagnostics while removing duplicates.
    return tuple(dict.fromkeys(values))


def hosted_redactions(
    api_key: str | None, headers: Mapping[str, str], endpoint: str
) -> tuple[str, ...]:
    """Collect the API key, the global header values and the endpoint path for the same use.

    The shorter path segments are the routes that the SDK adds, such as "bitcoin".
    """
    keys = (api_key,) if api_key else ()
    path = (
        value
        for component in urlsplit(endpoint).path.split("/")
        for value in (component, unquote(component))
        if len(value) >= UNBOUNDED_VARIANT_LENGTH
    )
    return tuple(dict.fromkeys((*keys, *header_redactions(headers), *path)))


def header_redactions(headers: Mapping[str, str]) -> list[str]:
    """Collect header values, and the credentials inside an authorization header."""
    values: list[str] = []
    for name, value in headers.items():
        if value:
            # The HTTP client sends the value without the spaces around it.
            values.append(value.strip())
            scheme, _, credential = " ".join(value.split(None, 1)).partition(" ")
            if credential and (
                name.lower() in {"authorization", "proxy-authorization"}
                or scheme.lower() in {"bearer", "basic"}
            ):
                credential = credential.strip()
                values.append(credential)
                if scheme.lower() == "basic":
                    try:
                        decoded = base64.b64decode(credential, validate=True).decode()
                    except (ValueError, UnicodeDecodeError):
                        pass
                    else:
                        values.append(decoded)
                        if ":" in decoded:
                            username, password = decoded.split(":", 1)
                            values.extend((username, password))
    return values


def normalize_endpoint(value: str, *, local_http_only: bool = False) -> str:
    parsed = _split_url(value)
    if parsed is None or not parsed.scheme or not parsed.netloc:
        raise ErpcConfigError("endpoint must be an absolute HTTP(S) URL")
    local = parsed.hostname in {"127.0.0.1", "::1", "localhost"}
    allowed = parsed.scheme == "https" or (
        parsed.scheme == "http" and (not local_http_only or local)
    )
    if not allowed:
        message = (
            "endpoint must use HTTPS except on localhost"
            if local_http_only
            else "endpoint must use HTTP or HTTPS"
        )
        raise ErpcConfigError(message)
    path = parsed.path.rstrip("/") or "/"
    return urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def _normalize_new_hosted_endpoint(value: object, field_name: str) -> str:
    """Normalize a sealed-client hosted root without retaining userinfo."""
    message = f"{field_name} must be an absolute HTTP(S) URL"
    if not isinstance(value, str):
        raise ErpcConfigError(message)
    candidate = value.strip()
    parsed = _split_url(candidate)
    if (
        parsed is None
        or "#" in candidate
        or parsed.scheme.lower() not in {"http", "https"}
        or not parsed.netloc
        or not parsed.hostname
        or "@" in parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise ErpcConfigError(message)
    path = parsed.path.rstrip("/") or "/"
    return urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def endpoint_with_path(endpoint: str, path: str) -> str:
    parsed = urlsplit(endpoint)
    base = parsed.path.rstrip("/")
    joined = f"{base}/{path.lstrip('/')}"
    return urlunsplit((parsed.scheme, parsed.netloc, joined, "", ""))


def websocket_url(endpoint: str, api_key: str, path: str = "") -> str:
    parsed = urlsplit(endpoint_with_path(endpoint, path))
    scheme = "wss" if parsed.scheme == "https" else "ws"
    query = urlencode({"api-key": api_key}, quote_via=quote)
    return urlunsplit((scheme, parsed.netloc, parsed.path, query, ""))


@dataclass(frozen=True, repr=False, slots=True)
class RpcEndpointConfig:
    """A caller-owned direct JSON-RPC HTTP/WebSocket endpoint."""

    http_url: str
    websocket_url: str | None = None
    headers: Mapping[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        object.__setattr__(self, "http_url", _direct_url(self.http_url, websocket=False))
        if self.websocket_url is not None:
            object.__setattr__(
                self,
                "websocket_url",
                _direct_url(self.websocket_url, websocket=True),
            )
        if not isinstance(self.headers, Mapping):
            raise ErpcConfigError("direct endpoint headers must be a mapping")
        if not all(
            isinstance(name, str)
            and name
            and name.isascii()
            and all(character.isalnum() or character in "!#$%&'*+-.^_`|~" for character in name)
            and isinstance(value, str)
            and value.isascii()
            and all(
                ord(character) >= 0x20 and ord(character) != 0x7F or character == "\t"
                for character in value
            )
            for name, value in self.headers.items()
        ):
            raise ErpcConfigError("direct endpoint headers must contain valid HTTP values")
        object.__setattr__(self, "headers", dict(self.headers))

    def __repr__(self) -> str:
        websocket = None if self.websocket_url is None else _origin_url(self.websocket_url)
        return (
            f"RpcEndpointConfig(http_url={_origin_url(self.http_url)!r}, "
            f"websocket_url={websocket!r}, header_names={list(self.headers)!r})"
        )


def _sui_base_url(value: object) -> str:
    """Validate a direct Sui gRPC-Web prefix without rewriting its target."""
    message = "Sui gRPC-Web endpoint must be an absolute HTTP(S) URL"
    if not isinstance(value, str):
        raise ErpcConfigError(message)
    candidate = value.strip()
    parsed = _split_url(candidate)
    if (
        parsed is None
        or "#" in candidate
        or parsed.scheme.lower() not in {"http", "https"}
        or not parsed.netloc
        or not parsed.hostname
        or "@" in parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise ErpcConfigError(message)
    return candidate


@dataclass(frozen=True, repr=False, slots=True)
class SuiGrpcWebEndpointConfig:
    """Caller-owned Sui gRPC-Web base prefix and scoped headers."""

    base_url: str
    headers: Mapping[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        object.__setattr__(self, "base_url", _sui_base_url(self.base_url))
        if not isinstance(self.headers, Mapping):
            raise ErpcConfigError("Sui gRPC-Web endpoint headers must be a mapping")
        if not all(
            isinstance(name, str)
            and name
            and name.isascii()
            and all(character.isalnum() or character in "!#$%&'*+-.^_`|~" for character in name)
            and isinstance(value, str)
            and value.isascii()
            and all(
                ord(character) >= 0x20 and ord(character) != 0x7F or character == "\t"
                for character in value
            )
            for name, value in self.headers.items()
        ):
            raise ErpcConfigError("Sui gRPC-Web endpoint headers must contain valid HTTP values")
        object.__setattr__(self, "headers", dict(self.headers))

    def __repr__(self) -> str:
        public = _origin_url(self.base_url)
        return f"SuiGrpcWebEndpointConfig(base_url={public!r}, header_names={list(self.headers)!r})"


@dataclass(frozen=True, repr=False, slots=True)
class ErpcClientConfig:
    """Configuration for :class:`ErpcClient`; credentials are hidden in repr."""

    api_key: str | None = None
    endpoint: str = DEFAULT_ENDPOINT
    account_endpoint: str = DEFAULT_ACCOUNT_ENDPOINT
    user_endpoint: str = DEFAULT_USER_ENDPOINT
    headers: Mapping[str, str] = field(default_factory=dict)
    timeout: float = DEFAULT_TIMEOUT
    avalanche_endpoint: str = DEFAULT_AVALANCHE_ENDPOINT
    solana_rpc: RpcEndpointConfig | None = None
    ethereum_rpc: RpcEndpointConfig | None = None
    avalanche_c_rpc: RpcEndpointConfig | None = None
    base_endpoint: str = DEFAULT_BASE_ENDPOINT
    base_rpc: RpcEndpointConfig | None = None
    arbitrum_endpoint: str = DEFAULT_ARBITRUM_ENDPOINT
    arbitrum_rpc: RpcEndpointConfig | None = None
    bitcoin_rpc: RpcEndpointConfig | None = None
    polygon_endpoint: str = DEFAULT_POLYGON_ENDPOINT
    polygon_rpc: RpcEndpointConfig | None = None
    bsc_endpoint: str = DEFAULT_BSC_ENDPOINT
    bsc_rpc: RpcEndpointConfig | None = None
    optimism_endpoint: str = DEFAULT_OPTIMISM_ENDPOINT
    optimism_rpc: RpcEndpointConfig | None = None
    kaia_endpoint: str = DEFAULT_KAIA_ENDPOINT
    kaia_rpc: RpcEndpointConfig | None = None
    soneium_endpoint: str = DEFAULT_SONEIUM_ENDPOINT
    soneium_rpc: RpcEndpointConfig | None = None
    monad_endpoint: str = DEFAULT_MONAD_ENDPOINT
    monad_rpc: RpcEndpointConfig | None = None
    hyperliquid_endpoint: str = DEFAULT_HYPERLIQUID_ENDPOINT
    hyperliquid_rpc: RpcEndpointConfig | None = None
    arc_endpoint: str = DEFAULT_ARC_ENDPOINT
    arc_rpc: RpcEndpointConfig | None = None
    robinhood_endpoint: str = DEFAULT_ROBINHOOD_ENDPOINT
    robinhood_rpc: RpcEndpointConfig | None = None
    near_endpoint: str = DEFAULT_NEAR_ENDPOINT
    near_rpc: RpcEndpointConfig | None = None
    tron_endpoint: str = DEFAULT_TRON_ENDPOINT
    tron_rpc: RpcEndpointConfig | None = None
    sui_endpoint: str = DEFAULT_SUI_ENDPOINT
    sui_grpc_web: SuiGrpcWebEndpointConfig | None = None
    # The base URL of a TRON node's HTTP API, for ``tron.wallet`` and ``tron.wallet_solidity``.
    tron_http: RpcEndpointConfig | None = None

    def __post_init__(self) -> None:
        if self.api_key is not None and not isinstance(self.api_key, str):
            raise ErpcConfigError("api_key must be a string")
        key = self.api_key.strip() if self.api_key is not None else ""
        has_direct = any(
            endpoint is not None
            for endpoint in (
                self.solana_rpc,
                self.ethereum_rpc,
                self.avalanche_c_rpc,
                self.base_rpc,
                self.arbitrum_rpc,
                self.bitcoin_rpc,
                self.polygon_rpc,
                self.bsc_rpc,
                self.optimism_rpc,
                self.kaia_rpc,
                self.soneium_rpc,
                self.monad_rpc,
                self.hyperliquid_rpc,
                self.arc_rpc,
                self.robinhood_rpc,
                self.near_rpc,
                self.tron_rpc,
                self.tron_http,
                self.sui_grpc_web,
            )
        )
        if not key and not has_direct:
            raise ErpcConfigError("api_key must not be empty")
        if not isinstance(self.timeout, (int, float)) or self.timeout <= 0:
            raise ErpcConfigError("timeout must be positive")
        object.__setattr__(self, "api_key", key or None)
        object.__setattr__(self, "endpoint", normalize_endpoint(self.endpoint))
        object.__setattr__(self, "avalanche_endpoint", normalize_endpoint(self.avalanche_endpoint))
        object.__setattr__(self, "account_endpoint", normalize_endpoint(self.account_endpoint))
        object.__setattr__(self, "user_endpoint", normalize_endpoint(self.user_endpoint))
        object.__setattr__(
            self,
            "base_endpoint",
            _normalize_new_hosted_endpoint(self.base_endpoint, "base_endpoint"),
        )
        object.__setattr__(
            self,
            "arbitrum_endpoint",
            _normalize_new_hosted_endpoint(self.arbitrum_endpoint, "arbitrum_endpoint"),
        )
        for name in (
            "polygon_endpoint",
            "bsc_endpoint",
            "optimism_endpoint",
            "kaia_endpoint",
            "soneium_endpoint",
            "monad_endpoint",
            "hyperliquid_endpoint",
            "arc_endpoint",
            "robinhood_endpoint",
            "near_endpoint",
            "tron_endpoint",
            "sui_endpoint",
        ):
            object.__setattr__(
                self,
                name,
                _normalize_new_hosted_endpoint(getattr(self, name), name),
            )
        object.__setattr__(self, "headers", dict(self.headers))
        object.__setattr__(self, "timeout", float(self.timeout))
        for endpoint in (
            self.solana_rpc,
            self.ethereum_rpc,
            self.avalanche_c_rpc,
            self.base_rpc,
            self.arbitrum_rpc,
            self.bitcoin_rpc,
            self.polygon_rpc,
            self.bsc_rpc,
            self.optimism_rpc,
            self.kaia_rpc,
            self.soneium_rpc,
            self.monad_rpc,
            self.hyperliquid_rpc,
            self.arc_rpc,
            self.robinhood_rpc,
            self.near_rpc,
            self.tron_rpc,
            self.tron_http,
        ):
            if endpoint is not None and not isinstance(endpoint, RpcEndpointConfig):
                raise ErpcConfigError("direct RPC overrides must use RpcEndpointConfig")
        if self.sui_grpc_web is not None and not isinstance(
            self.sui_grpc_web, SuiGrpcWebEndpointConfig
        ):
            raise ErpcConfigError("sui_grpc_web must use SuiGrpcWebEndpointConfig")
        for name, endpoint in (
            ("arbitrum_rpc", self.arbitrum_rpc),
            ("bitcoin_rpc", self.bitcoin_rpc),
            ("polygon_rpc", self.polygon_rpc),
            ("bsc_rpc", self.bsc_rpc),
            ("optimism_rpc", self.optimism_rpc),
            ("kaia_rpc", self.kaia_rpc),
            ("soneium_rpc", self.soneium_rpc),
            ("monad_rpc", self.monad_rpc),
            ("hyperliquid_rpc", self.hyperliquid_rpc),
            ("arc_rpc", self.arc_rpc),
            ("robinhood_rpc", self.robinhood_rpc),
            ("near_rpc", self.near_rpc),
            ("tron_rpc", self.tron_rpc),
            ("tron_http", self.tron_http),
        ):
            if endpoint is not None and endpoint.websocket_url is not None:
                raise ErpcConfigError(f"{name} does not support WebSocket URLs")

    def __repr__(self) -> str:
        key = "[REDACTED]" if self.api_key is not None else None
        return (
            f"ErpcClientConfig(api_key={key!r}, "
            f"endpoint={_origin_url(self.endpoint)!r}, "
            f"avalanche_endpoint={_origin_url(self.avalanche_endpoint)!r}, "
            f"account_endpoint={_origin_url(self.account_endpoint)!r}, "
            f"user_endpoint={_origin_url(self.user_endpoint)!r}, "
            f"header_names={list(self.headers)!r}, timeout={self.timeout!r}, "
            f"solana_rpc={self.solana_rpc!r}, ethereum_rpc={self.ethereum_rpc!r}, "
            f"avalanche_c_rpc={self.avalanche_c_rpc!r}, "
            f"base_endpoint={_origin_url(self.base_endpoint)!r}, "
            f"base_rpc={self.base_rpc!r}, "
            f"arbitrum_endpoint={_origin_url(self.arbitrum_endpoint)!r}, "
            f"arbitrum_rpc={self.arbitrum_rpc!r}, "
            f"bitcoin_rpc={self.bitcoin_rpc!r}, "
            f"polygon_endpoint={_origin_url(self.polygon_endpoint)!r}, "
            f"polygon_rpc={self.polygon_rpc!r}, "
            f"bsc_endpoint={_origin_url(self.bsc_endpoint)!r}, "
            f"bsc_rpc={self.bsc_rpc!r}, "
            f"optimism_endpoint={_origin_url(self.optimism_endpoint)!r}, "
            f"optimism_rpc={self.optimism_rpc!r}, "
            f"kaia_endpoint={_origin_url(self.kaia_endpoint)!r}, "
            f"kaia_rpc={self.kaia_rpc!r}, "
            f"soneium_endpoint={_origin_url(self.soneium_endpoint)!r}, "
            f"soneium_rpc={self.soneium_rpc!r}, "
            f"monad_endpoint={_origin_url(self.monad_endpoint)!r}, "
            f"monad_rpc={self.monad_rpc!r}, "
            f"hyperliquid_endpoint={_origin_url(self.hyperliquid_endpoint)!r}, "
            f"hyperliquid_rpc={self.hyperliquid_rpc!r}, "
            f"arc_endpoint={_origin_url(self.arc_endpoint)!r}, "
            f"arc_rpc={self.arc_rpc!r}, "
            f"robinhood_endpoint={_origin_url(self.robinhood_endpoint)!r}, "
            f"robinhood_rpc={self.robinhood_rpc!r}, "
            f"near_endpoint={_origin_url(self.near_endpoint)!r}, "
            f"near_rpc={self.near_rpc!r}, "
            f"tron_endpoint={_origin_url(self.tron_endpoint)!r}, "
            f"tron_rpc={self.tron_rpc!r}, "
            f"sui_endpoint={_origin_url(self.sui_endpoint)!r}, "
            f"sui_grpc_web={self.sui_grpc_web!r}, "
            f"tron_http={self.tron_http!r})"
        )


@dataclass(frozen=True, repr=False, slots=True)
class ErpcCloudClientConfig:
    """Configuration for scoped Cloud reads."""

    access_token: str
    endpoint: str = DEFAULT_USER_ENDPOINT
    headers: Mapping[str, str] = field(default_factory=dict)
    timeout: float = DEFAULT_TIMEOUT

    def __post_init__(self) -> None:
        token = self.access_token.strip()
        if not token:
            raise ErpcConfigError("access_token must not be empty")
        if not isinstance(self.timeout, (int, float)) or self.timeout <= 0:
            raise ErpcConfigError("timeout must be positive")
        object.__setattr__(self, "access_token", token)
        object.__setattr__(
            self, "endpoint", normalize_endpoint(self.endpoint, local_http_only=True)
        )
        object.__setattr__(self, "headers", dict(self.headers))
        object.__setattr__(self, "timeout", float(self.timeout))

    def __repr__(self) -> str:
        return (
            "ErpcCloudClientConfig(access_token='[REDACTED]', "
            f"endpoint={_origin_url(self.endpoint)!r}, header_names={list(self.headers)!r}, "
            f"timeout={self.timeout!r})"
        )
