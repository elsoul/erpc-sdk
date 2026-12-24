"""The settings of the two clients."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field

from ..errors import ErpcConfigError
from ._defaults import (
    DEFAULT_ACCOUNT_ENDPOINT,
    DEFAULT_ARBITRUM_ENDPOINT,
    DEFAULT_ARC_ENDPOINT,
    DEFAULT_AVALANCHE_ENDPOINT,
    DEFAULT_BASE_ENDPOINT,
    DEFAULT_BSC_ENDPOINT,
    DEFAULT_ENDPOINT,
    DEFAULT_HYPERLIQUID_ENDPOINT,
    DEFAULT_KAIA_ENDPOINT,
    DEFAULT_MONAD_ENDPOINT,
    DEFAULT_NEAR_ENDPOINT,
    DEFAULT_OPTIMISM_ENDPOINT,
    DEFAULT_POLYGON_ENDPOINT,
    DEFAULT_ROBINHOOD_ENDPOINT,
    DEFAULT_SONEIUM_ENDPOINT,
    DEFAULT_SUI_ENDPOINT,
    DEFAULT_TIMEOUT,
    DEFAULT_TRON_ENDPOINT,
    DEFAULT_USER_ENDPOINT,
)
from ._endpoints import (
    RpcEndpointConfig,
    SuiGrpcWebEndpointConfig,
    _normalize_new_hosted_endpoint,
    _origin_url,
    normalize_endpoint,
)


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
            raise ErpcConfigError(
                "api_key must not be empty; create an RPC key at "
                "https://dashboard.erpc.global/en/user/settings/rpc-keys, "
                "or set the endpoint of your own node, such as solana_rpc"
            )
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
        if self.access_token is not None and not isinstance(self.access_token, str):
            raise ErpcConfigError("access_token must be a string")
        token = self.access_token.strip() if self.access_token is not None else ""
        if not token:
            raise ErpcConfigError(
                "access_token must not be empty; create an API key at "
                "https://dashboard.erpc.global/en/user/settings/api-keys"
            )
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
